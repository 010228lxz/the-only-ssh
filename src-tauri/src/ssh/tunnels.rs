//! All libssh2 channels are driven by the worker that owns their session.
//! Both listeners and reverse-forward destinations are restricted to loopback.
use super::{is_eagain, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use ssh2::{Channel, Session};
use std::{
    io::{self, ErrorKind::WouldBlock, Read, Write},
    net::{Ipv4Addr, Ipv6Addr, Shutdown, TcpListener, TcpStream},
    time::{Duration, Instant},
};

const LOCAL: &str = "127.0.0.1";
#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Local,
    Remote,
    Dynamic,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum TunnelAction {
    List,
    Stop {
        id: String,
    },
    Start {
        mode: Mode,
        port: u16,
        host: String,
        target_port: u16,
    },
}

#[derive(Default)]
struct Pipe {
    data: Vec<u8>,
    pos: usize,
    eof: bool,
}
impl Pipe {
    fn pump(&mut self, from: &mut impl Read, to: &mut impl Write) -> io::Result<bool> {
        if self.eof {
            return Ok(false);
        }
        if self.pos == self.data.len() {
            self.data.resize(32768, 0);
            let n = match from.read(&mut self.data) {
                Err(e) if e.kind() == WouldBlock => {
                    self.data.clear();
                    self.pos = 0;
                    return Ok(false);
                }
                other => other?,
            };
            self.data.truncate(n);
            self.pos = 0;
            if n == 0 {
                self.eof = true;
                return Ok(true);
            }
        }
        match to.write(&self.data[self.pos..]) {
            Err(e) if e.kind() == WouldBlock => Ok(false),
            Ok(0) => Err(io::ErrorKind::WriteZero.into()),
            result => {
                self.pos += result?;
                Ok(true)
            }
        }
    }
}

pub(super) struct Relay {
    socket: TcpStream,
    channel: Channel,
    up: Pipe,
    down: Pipe,
    sent: bool,
    half_closed: Option<Instant>,
}
impl Relay {
    pub(super) fn new(socket: TcpStream, channel: Channel) -> io::Result<Self> {
        socket.set_nonblocking(true)?;
        socket.set_nodelay(true)?;
        Ok(Self {
            socket,
            channel,
            up: Pipe::default(),
            down: Pipe::default(),
            sent: false,
            half_closed: None,
        })
    }
    pub(super) fn pump(&mut self, jump: bool) -> io::Result<Option<bool>> {
        let mut busy = self.up.pump(&mut self.socket, &mut self.channel)?;
        if self.up.eof && !self.sent {
            if jump {
                return Ok(None);
            }
            match self.channel.send_eof() {
                Ok(()) => self.sent = true,
                Err(e) if is_eagain(&e) => (),
                Err(e) => return Err(e.into()),
            }
        }
        let was_done = self.down.eof;
        busy |= self.down.pump(&mut self.channel, &mut self.socket)?;
        if self.down.eof && !was_done {
            let _ = self.socket.shutdown(Shutdown::Write);
        }
        if self.down.eof && (self.sent || jump) {
            return Ok(None);
        }
        if (self.up.eof || self.down.eof)
            && self.half_closed.get_or_insert_with(Instant::now).elapsed()
                > Duration::from_secs(120)
            && !busy
        {
            return Ok(None);
        }
        Ok(Some(busy))
    }
}

// Parse one complete SOCKS5 frame at a time without consuming any application data.
struct Greeting {
    socket: TcpStream,
    started: Instant,
    methods_done: bool,
}
impl Greeting {
    fn poll(&mut self) -> io::Result<Option<(String, u16)>> {
        let bad = || io::Error::from(io::ErrorKind::InvalidData);
        if self.started.elapsed() > Duration::from_secs(10) {
            return Err(bad());
        }
        let mut b = [0; 262];
        let n = match self.socket.peek(&mut b) {
            Err(e) if e.kind() == WouldBlock => return Ok(None),
            Ok(0) => return Err(bad()),
            r => r?,
        };
        if n < 2 {
            return Ok(None);
        }
        if b[0] != 5 {
            return Err(bad());
        }
        if !self.methods_done {
            let len = b[1] as usize + 2;
            if n < len {
                return Ok(None);
            }
            if !b[2..len].contains(&0) {
                let _ = self.socket.write_all(&[5, 255]);
                return Err(bad());
            }
            self.socket.read_exact(&mut b[..len])?;
            self.socket.write_all(&[5, 0])?;
            self.methods_done = true;
            return Ok(None);
        }
        if n < 5 {
            return Ok(None);
        }
        if b[1] != 1 || b[2] != 0 {
            return Err(bad());
        }
        let end = match b[3] {
            1 => 8,
            3 => 5 + b[4] as usize,
            4 => 20,
            _ => return Err(bad()),
        };
        if n < end + 2 {
            return Ok(None);
        }
        self.socket.read_exact(&mut b[..end + 2])?;
        let host = match b[3] {
            1 => Ipv4Addr::new(b[4], b[5], b[6], b[7]).to_string(),
            4 => Ipv6Addr::from(<[u8; 16]>::try_from(&b[4..20]).unwrap()).to_string(),
            _ => std::str::from_utf8(&b[5..end])
                .map_err(|_| bad())?
                .to_string(),
        };
        let port = u16::from_be_bytes([b[end], b[end + 1]]);
        if !valid_target(&host, port) {
            return Err(bad());
        }
        Ok(Some((host, port)))
    }
}
fn valid_target(host: &str, port: u16) -> bool {
    port > 0 && !host.is_empty() && host.len() <= 255 && !host.contains([' ', '\n', '\r', '\0'])
}

enum Listener {
    Local(TcpListener),
    Remote(ssh2::Listener),
}
struct Tunnel {
    id: String,
    listener: Listener,
    mode: Mode,
    port: u16,
    host: String,
    target_port: u16,
    clients: Vec<Relay>,
    pending: Vec<Greeting>,
    error: Option<String>,
}
impl Tunnel {
    fn accept(&mut self, session: &Session) -> AppResult<Option<Relay>> {
        if self.clients.len() >= 32 {
            return Ok(None);
        }
        let (mut socket, host, port) = match &mut self.listener {
            Listener::Remote(listener) => {
                let channel = match listener.accept() {
                    Err(e) if is_eagain(&e) => return Ok(None),
                    r => r.map_err(|e| e.to_string())?,
                };
                let socket = TcpStream::connect_timeout(
                    &(Ipv4Addr::LOCALHOST, self.target_port).into(),
                    Duration::from_millis(500),
                )?;
                return Ok(Some(Relay::new(socket, channel)?));
            }
            Listener::Local(listener) => {
                if self.pending.len() < 16 {
                    match listener.accept() {
                        Ok((socket, _)) => {
                            socket.set_nonblocking(true)?;
                            self.pending.push(Greeting {
                                socket,
                                started: Instant::now(),
                                methods_done: false,
                            });
                        }
                        Err(e) if e.kind() == WouldBlock => (),
                        Err(e) => return Err(e.into()),
                    }
                }
                if self.mode == Mode::Dynamic {
                    let mut ready = None;
                    for i in (0..self.pending.len()).rev() {
                        match self.pending[i].poll() {
                            Ok(Some((host, port))) => {
                                ready = Some((self.pending.swap_remove(i).socket, host, port));
                                break;
                            }
                            Ok(None) => (),
                            Err(_) => {
                                self.pending.swap_remove(i);
                            }
                        }
                    }
                    match ready {
                        Some(v) => v,
                        None => return Ok(None),
                    }
                } else if let Some(g) = self.pending.pop() {
                    (g.socket, self.host.clone(), self.target_port)
                } else {
                    return Ok(None);
                }
            }
        };
        let timeout = session.timeout();
        session.set_timeout(5000);
        session.set_blocking(true);
        let result = session.channel_direct_tcpip(&host, port, None);
        session.set_blocking(false);
        session.set_timeout(timeout);
        if self.mode == Mode::Dynamic {
            socket.write_all(&[
                5,
                if result.is_ok() { 0 } else { 5 },
                0,
                1,
                0,
                0,
                0,
                0,
                0,
                0,
            ])?;
        }
        Ok(Some(Relay::new(
            socket,
            result.map_err(|e| e.to_string())?,
        )?))
    }
}
#[derive(Default)]
pub(super) struct Tunnels(Vec<Tunnel>);
impl Tunnels {
    pub(super) fn action(&mut self, s: &Session, action: TunnelAction) -> AppResult<Value> {
        match action {
            TunnelAction::List => (),
            TunnelAction::Stop { id } => self.0.retain(|t| t.id != id),
            TunnelAction::Start {
                mode,
                port,
                mut host,
                target_port,
            } => {
                if self.0.len() >= 16 {
                    return Err("Close a tunnel before starting another".into());
                }
                if mode == Mode::Remote {
                    host = LOCAL.into()
                }
                if port == 0 || (mode != Mode::Dynamic && !valid_target(&host, target_port)) {
                    return Err("Enter a valid host and ports from 1 to 65535".into());
                }
                let listener = if mode == Mode::Remote {
                    Listener::Remote(
                        s.channel_forward_listen(port, Some(LOCAL), Some(16))
                            .map_err(|e| format!("Remote forwarding failed: {e}"))?
                            .0,
                    )
                } else {
                    let listener = TcpListener::bind((LOCAL, port))?;
                    listener.set_nonblocking(true)?;
                    Listener::Local(listener)
                };
                self.0.push(Tunnel {
                    id: uuid::Uuid::new_v4().to_string(),
                    listener,
                    mode,
                    port,
                    host,
                    target_port,
                    clients: vec![],
                    pending: vec![],
                    error: None,
                });
            }
        }
        Ok(Value::Array(
            self.0
                .iter()
                .map(|t| {
                    json!({
                        "id":t.id, "mode":t.mode, "port":t.port, "host":t.host,
                        "target_port":t.target_port, "clients":t.clients.len(), "error":t.error
                    })
                })
                .collect(),
        ))
    }
    pub(super) fn pump(&mut self, s: &Session) -> bool {
        let mut busy = false;
        for tunnel in &mut self.0 {
            match tunnel.accept(s) {
                Ok(Some(r)) => {
                    tunnel.error = None;
                    tunnel.clients.push(r);
                    busy = true
                }
                Ok(None) => (),
                Err(e) => tunnel.error = Some(e.message),
            }
            tunnel.clients.retain_mut(|r| match r.pump(false) {
                Ok(Some(active)) => {
                    busy |= active;
                    true
                }
                _ => false,
            });
        }
        busy
    }
}
