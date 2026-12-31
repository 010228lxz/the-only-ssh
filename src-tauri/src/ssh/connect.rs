//! Connection setup: address resolution, TCP connect, SSH handshake, host-key verification and
//! authentication. Everything here runs on a blocking thread and is bounded by timeouts.
use super::{code, Closer, ConnectOutcome};
use crate::error::{AppError, AppResult, ErrorKind};
use crate::events::Events;
use crate::hosts::Host;
use crate::knownhosts::{
    self, fingerprint_sha256, HostKey, KnownHosts, KnownKey, Verdict, LEGACY_PROBE_TYPES,
};
use serde::Deserialize;
use serde_json::json;
use ssh2::{HashType, HostKeyType, MethodType, Session};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::mpsc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy)]
pub struct Timeouts {
    /// Per resolved address.
    pub tcp_connect: Duration,
    /// Over all addresses of a host.
    pub tcp_total: Duration,
    /// Name resolution.
    pub resolve: Duration,
    /// libssh2 timeout (ms) during the handshake and authentication.
    pub handshake_ms: u32,
    /// libssh2 timeout (ms) for blocking calls once the session is up (SFTP, channel opens).
    pub operation_ms: u32,
    /// SSH keepalive interval in seconds.
    pub keepalive_secs: u32,
    /// Artificial pause after every transferred chunk; tests use it to keep a transfer running.
    #[cfg(test)]
    pub chunk_delay: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            tcp_connect: Duration::from_secs(10),
            tcp_total: Duration::from_secs(30),
            resolve: Duration::from_secs(10),
            handshake_ms: 30_000,
            operation_ms: 30_000,
            keepalive_secs: 15,
            #[cfg(test)]
            chunk_delay: Duration::ZERO,
        }
    }
}

/// The host key the user confirmed in the UI. It is only honoured if the server presents exactly
/// this key, so a key swapped between the prompt and the retry is caught.
#[derive(Debug, Clone, Deserialize)]
pub struct AcceptedKey {
    pub fingerprint: String,
    /// The user agreed to replace a different key on record.
    #[serde(default)]
    pub replace: bool,
}

pub struct ConnectParams {
    pub exchange: Option<crate::interactive::Exchange>,
    pub host: Host,
    pub secret: Option<String>,
    pub cols: u32,
    pub rows: u32,
    pub accept: Option<AcceptedKey>,
    pub timeouts: Timeouts,
}

/// How to influence which host-key algorithm the server uses.
#[derive(Clone, Copy)]
enum HostKeyChoice<'a> {
    Default,
    /// Offer these first, then everything else libssh2 supports.
    Prefer(&'a [&'a str]),
    /// Offer only these; the handshake fails if the server has no such key.
    Only(&'a [&'a str]),
}

struct Link {
    session: Session,
    tcp: TcpStream,
    key: HostKey,
}

pub(super) fn key_type_name(t: HostKeyType) -> &'static str {
    match t {
        HostKeyType::Rsa => "ssh-rsa",
        HostKeyType::Dss => "ssh-dss",
        HostKeyType::Ecdsa256 => "ecdsa-sha2-nistp256",
        HostKeyType::Ecdsa384 => "ecdsa-sha2-nistp384",
        HostKeyType::Ecdsa521 => "ecdsa-sha2-nistp521",
        HostKeyType::Ed25519 => "ssh-ed25519",
        HostKeyType::Unknown => "unknown",
    }
}

fn connect_failed(message: impl Into<String>) -> AppError {
    AppError::new(ErrorKind::ConnectFailed, message)
}

// Preserve host-key metadata and OS codes when annotating a failure for the UI.
fn at_stage(stage: &'static str) -> impl FnOnce(AppError) -> AppError {
    move |mut error| {
        let details = error.details.get_or_insert_with(|| json!({}));
        if let Some(object) = details.as_object_mut() {
            object.entry("stage").or_insert(json!(stage));
        }
        error
    }
}

/// Resolves `host` (IPv4/IPv6 literal with or without brackets, or a name) to all of its addresses.
fn resolve(host: &str, port: u16, timeout: Duration) -> AppResult<Vec<SocketAddr>> {
    let name = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    if let Ok(ip) = name.parse::<IpAddr>() {
        return Ok(vec![SocketAddr::new(ip, port)]);
    }
    let (tx, rx) = mpsc::channel();
    let lookup = name.clone();
    std::thread::spawn(move || {
        let result = (lookup.as_str(), port)
            .to_socket_addrs()
            .map(|it| it.collect::<Vec<_>>());
        let _ = tx.send(result);
    });
    match rx.recv_timeout(timeout) {
        Ok(Ok(addrs)) if !addrs.is_empty() => Ok(addrs),
        Ok(Ok(_)) => Err(connect_failed(format!("No address found for {name}"))),
        Ok(Err(e)) => Err(connect_failed(format!("Could not resolve {name}: {e}"))),
        Err(_) => Err(AppError::new(
            ErrorKind::Timeout,
            format!("Resolving {name} timed out"),
        )),
    }
}

fn configure_socket(tcp: &TcpStream) {
    let _ = tcp.set_nodelay(true);
    // OS-level keepalive so a silently vanished peer is noticed even while the SSH layer is idle.
    let keepalive = socket2::TcpKeepalive::new()
        .with_time(Duration::from_secs(20))
        .with_interval(Duration::from_secs(10))
        .with_retries(3);
    let _ = socket2::SockRef::from(tcp).set_tcp_keepalive(&keepalive);
}

/// Tries every address in turn within the overall budget.
fn tcp_connect(addrs: &[SocketAddr], label: &str, t: Timeouts) -> AppResult<TcpStream> {
    let deadline = Instant::now() + t.tcp_total;
    let mut last: Option<std::io::Error> = None;
    for addr in addrs {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match TcpStream::connect_timeout(addr, t.tcp_connect.min(remaining)) {
            Ok(tcp) => {
                configure_socket(&tcp);
                return Ok(tcp);
            }
            Err(e) => last = Some(e),
        }
    }
    Err(match last {
        Some(e) if e.kind() == std::io::ErrorKind::TimedOut => AppError::new(
            ErrorKind::Timeout,
            format!("Connecting to {label} timed out"),
        ),
        Some(e) => connect_failed(format!("Could not connect to {label}: {e}"))
            .with_details(json!({ "os_code": e.raw_os_error(), "refused": e.kind() == std::io::ErrorKind::ConnectionRefused })),
        None => connect_failed(format!("Could not connect to {label}")),
    })
}

fn apply_host_key_choice(session: &Session, choice: HostKeyChoice<'_>) {
    let ordered: Vec<&str> = match choice {
        HostKeyChoice::Default => return,
        HostKeyChoice::Only(algs) => algs.to_vec(),
        HostKeyChoice::Prefer(first) => {
            let supported = session
                .supported_algs(MethodType::HostKey)
                .unwrap_or_default();
            let mut ordered: Vec<&str> = first
                .iter()
                .copied()
                .filter(|a| supported.iter().any(|s| s == a))
                .collect();
            ordered.extend(supported.iter().copied().filter(|s| !first.contains(s)));
            ordered
        }
    };
    if !ordered.is_empty() {
        let _ = session.method_pref(MethodType::HostKey, &ordered.join(","));
    }
}

fn handshake_error(e: &ssh2::Error) -> AppError {
    use ssh2::ErrorCode::Session;
    match e.code() {
        Session(code::TIMEOUT | code::SOCKET_TIMEOUT) => AppError::new(
            ErrorKind::Timeout,
            "The server did not complete the SSH handshake in time",
        ),
        _ => connect_failed(format!("SSH handshake failed: {}", e.message())),
    }
}

impl Link {
    fn open(
        addrs: &[SocketAddr],
        label: &str,
        timeouts: Timeouts,
        choice: HostKeyChoice<'_>,
    ) -> AppResult<Link> {
        let tcp = tcp_connect(addrs, label, timeouts).map_err(at_stage("tcp"))?;
        Self::from_socket(tcp, timeouts, choice)
    }
    fn from_socket(
        tcp: TcpStream,
        timeouts: Timeouts,
        choice: HostKeyChoice<'_>,
    ) -> AppResult<Link> {
        let mut session = Session::new()
            .map_err(|e| AppError::other(format!("Could not create an SSH session: {e}")))?;
        session.set_timeout(timeouts.handshake_ms);
        apply_host_key_choice(&session, choice);
        session.set_tcp_stream(
            tcp.try_clone()
                .map_err(|e| connect_failed(format!("Could not set up the connection: {e}")))?,
        );
        session.handshake().map_err(|e| handshake_error(&e))?;

        let (_, key_type) = session
            .host_key()
            .ok_or_else(|| connect_failed("The server did not present a host key"))?;
        let digest = session
            .host_key_hash(HashType::Sha256)
            .ok_or_else(|| connect_failed("Could not compute the host key fingerprint"))?;
        let key = HostKey {
            key_type: key_type_name(key_type).to_string(),
            fingerprint: fingerprint_sha256(digest),
        };
        Ok(Link { session, tcp, key })
    }
}

fn unknown_key_error(host: &Host, key: &HostKey) -> AppError {
    AppError::new(
        ErrorKind::HostKeyUnknown,
        format!(
            "The authenticity of {}:{} cannot be established. Its {} key fingerprint is {}.",
            host.host, host.port, key.key_type, key.fingerprint
        ),
    )
    .with_details(json!({
        "host": host.host,
        "port": host.port,
        "key_type": key.key_type,
        "fingerprint": key.fingerprint,
    }))
}

fn changed_key_error(host: &Host, key: &HostKey, old: &KnownKey) -> AppError {
    AppError::new(
        ErrorKind::HostKeyChanged,
        format!(
            "The host key of {}:{} has changed. It may have been reinstalled, or someone may be \
             intercepting the connection. Connection refused.",
            host.host, host.port
        ),
    )
    .with_details(json!({
        "host": host.host,
        "port": host.port,
        "key_type": key.key_type,
        "fingerprint": key.fingerprint,
        "known_key_type": old.key_type,
        "known_fingerprint": old.fingerprint,
    }))
}

fn user_accepted(accept: Option<&AcceptedKey>, key: &HostKey, replacing: bool) -> bool {
    accept.is_some_and(|a| a.fingerprint == key.fingerprint && (a.replace || !replacing))
}

/// Looks for the key type a legacy record (written before key types were stored) was made with:
/// by default the server may now offer another type than back then, which is not an attack.
fn probe_legacy(
    first: &Link,
    old: &KnownKey,
    addrs: &[SocketAddr],
    label: &str,
    timeouts: Timeouts,
) -> Option<Link> {
    for key_type in LEGACY_PROBE_TYPES {
        if key_type == first.key.key_type {
            continue;
        }
        let Some(algs) = knownhosts::pinned_algorithms(key_type) else {
            continue;
        };
        if let Ok(link) = Link::open(addrs, label, timeouts, HostKeyChoice::Only(algs)) {
            if link.key.fingerprint == old.fingerprint {
                return Some(link);
            }
        }
    }
    None
}

fn verify_host_key(
    link: Link,
    host: &Host,
    known: &KnownHosts,
    accept: Option<&AcceptedKey>,
    addrs: &[SocketAddr],
    label: &str,
    timeouts: Timeouts,
) -> AppResult<Link> {
    let (name, port) = (host.host.as_str(), host.port);
    match known.check(name, port, &link.key) {
        Verdict::Match => Ok(link),
        Verdict::MatchLegacy => {
            // Same key as before; just add the key type to the record.
            let _ = known.record(name, port, &link.key);
            Ok(link)
        }
        Verdict::Unknown => {
            if user_accepted(accept, &link.key, false) {
                known.record(name, port, &link.key)?;
                Ok(link)
            } else {
                Err(unknown_key_error(host, &link.key))
            }
        }
        Verdict::Changed { known: old } => {
            if old.key_type.is_none() {
                if let Some(found) = probe_legacy(&link, &old, addrs, label, timeouts) {
                    let _ = known.record(name, port, &found.key);
                    return Ok(found);
                }
            }
            if user_accepted(accept, &link.key, true) {
                known.record(name, port, &link.key)?;
                Ok(link)
            } else {
                Err(changed_key_error(host, &link.key, &old))
            }
        }
    }
}

fn auth_error(e: &ssh2::Error, key_auth: bool) -> AppError {
    use ssh2::ErrorCode::Session;
    match e.code() {
        Session(code::AUTHENTICATION_FAILED) => AppError::new(
            ErrorKind::AuthFailed,
            if key_auth {
                "The server did not accept this private key for that user name"
            } else {
                "Authentication failed: wrong user name or password"
            },
        ),
        Session(code::PUBLICKEY_UNVERIFIED) => AppError::new(
            ErrorKind::AuthFailed,
            "The server did not accept this private key for that user name",
        ),
        Session(code::PASSWORD_EXPIRED) => AppError::new(
            ErrorKind::AuthFailed,
            "The password has expired; change it on the server first",
        ),
        Session(code::FILE | code::KEYFILE_AUTH_FAILED) if key_auth => AppError::new(
            ErrorKind::AuthFailed,
            "The private key could not be used. If it is encrypted, the passphrase is missing or \
             wrong; otherwise the file is not a supported private key.",
        ),
        Session(code::TIMEOUT | code::SOCKET_TIMEOUT) => AppError::new(
            ErrorKind::Timeout,
            "The server did not answer the authentication request in time",
        ),
        Session(code::SOCKET_SEND | code::SOCKET_DISCONNECT | code::SOCKET_RECV) => {
            connect_failed("The server closed the connection during authentication")
        }
        _ => AppError::new(
            ErrorKind::AuthFailed,
            format!("Authentication failed: {}", e.message()),
        ),
    }
}

/// Expands a leading `~` like a shell would, so keys typed as `~/.ssh/id_ed25519` work.
fn expand_home(path: &str) -> std::path::PathBuf {
    let rest = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\"));
    match (rest, dirs::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => std::path::PathBuf::from(path),
    }
}

fn authenticate(session: &Session, host: &Host, secret: Option<&str>) -> AppResult<()> {
    if host.auth == "agent" {
        // Set the socket on this agent only. Concurrent jump hosts may use different agents.
        let mut agent = session
            .agent()
            .map_err(|_| "Could not initialize SSH agent")?;
        if let Some(socket) = host.agent_socket.as_deref().filter(|s| !s.is_empty()) {
            agent
                .set_identity_path(&expand_home(socket))
                .map_err(|_| "Invalid agent socket")?;
        }
        agent.connect().map_err(|_| {
            "Cannot reach the SSH agent. Start your agent or check the socket path."
        })?;
        agent
            .list_identities()
            .map_err(|_| "Cannot list SSH agent identities")?;
        let keys = agent
            .identities()
            .map_err(|_| "Cannot read SSH agent identities")?;
        if keys.is_empty() {
            return Err("The SSH agent has no identities. Add or unlock a key first.".into());
        }
        for key in keys {
            match agent.userauth(&host.username, &key) {
                Ok(()) if session.authenticated() => return Ok(()),
                // A signed request can be partially accepted. Do not send the
                // remaining identities before the requested second factor.
                Err(e)
                    if host.mfa
                        && e.code() == ssh2::ErrorCode::Session(code::PUBLICKEY_UNVERIFIED) =>
                {
                    break
                }
                _ => {}
            }
        }
        return Err(AppError::new(
            ErrorKind::AuthFailed,
            "The server accepted none of the SSH agent identities.",
        ));
    } else if host.uses_key() {
        let key = host
            .key_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::new(
                    ErrorKind::KeyFile,
                    "No private key file is configured for this host",
                )
            })?;
        let key_path = expand_home(key);
        if !key_path.is_file() {
            return Err(AppError::new(
                ErrorKind::KeyFile,
                format!("Private key file not found: {}", key_path.display()),
            ));
        }
        session
            .userauth_pubkey_file(&host.username, None, &key_path, secret)
            .map_err(|e| {
                if host.mfa
                    && secret.is_none()
                    && matches!(
                        e.code(),
                        ssh2::ErrorCode::Session(code::FILE | code::KEYFILE_AUTH_FAILED)
                    )
                {
                    AppError::new(
                        ErrorKind::PasswordRequired,
                        "Enter the private key passphrase",
                    )
                } else {
                    auth_error(&e, true)
                }
            })?;
    } else {
        let password = secret.ok_or_else(|| {
            AppError::new(
                ErrorKind::PasswordRequired,
                "A password is required to connect to this host",
            )
        })?;
        session
            .userauth_password(&host.username, password)
            .map_err(|e| auth_error(&e, false))?;
    }
    if !session.authenticated() {
        return Err(AppError::new(
            ErrorKind::AuthFailed,
            "Authentication failed: wrong user name, password or key",
        ));
    }
    Ok(())
}

fn authorize(
    exchange: Option<&crate::interactive::Exchange>,
    known: &KnownHosts,
    host: &Host,
    secret: Option<&str>,
    accept: Option<&AcceptedKey>,
    socket: Option<TcpStream>,
    timeouts: Timeouts,
) -> AppResult<Link> {
    let label = format!("{}:{}", host.host, host.port);
    let addrs = if socket.is_none() {
        resolve(&host.host, host.port, timeouts.resolve).map_err(at_stage("resolve"))?
    } else {
        vec![]
    };

    // Offer the key type on record first so the server presents the same kind of key again.
    let recorded = known.lookup(&host.host, host.port);
    let pinned = recorded
        .as_ref()
        .and_then(|k| k.key_type.as_deref())
        .and_then(knownhosts::pinned_algorithms);
    let choice = pinned.map_or(HostKeyChoice::Default, HostKeyChoice::Prefer);
    let link = match socket {
        Some(tcp) => Link::from_socket(tcp, timeouts, choice),
        None => Link::open(&addrs, &label, timeouts, choice),
    }
    .map_err(at_stage("handshake"))?;
    let link = verify_host_key(link, host, known, accept, &addrs, &label, timeouts)
        .map_err(at_stage("host_key"))?;
    let primary = if host.auth == "interactive" {
        Ok(())
    } else {
        authenticate(&link.session, host, secret)
    };
    // libssh2 reports partial success as an authentication failure. Continue
    // on this same verified transport only when the profile requests MFA.
    if host.auth == "interactive"
        || (host.mfa && matches!(&primary,Err(e) if e.kind==ErrorKind::AuthFailed))
    {
        crate::interactive::authenticate(&link.session, &link.tcp, host, exchange)
            .map_err(at_stage("auth"))?;
    } else {
        primary.map_err(at_stage("auth"))?;
    }
    link.session.set_timeout(timeouts.operation_ms);
    Ok(link)
}

// libssh2 needs a socket for the next handshake. Only accept our own endpoint,
// then drop the listener before forwarding any data. The previous SSH session
// lives exactly as long as the nested connection.
fn bridge(link: Link, next: &Host) -> AppResult<TcpStream> {
    let channel = link
        .session
        .channel_direct_tcpip(&next.host, next.port, None)
        .map_err(|e| connect_failed(format!("Cannot reach {} via jump host: {e}", next.name)))?;
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    let socket = TcpStream::connect(listener.local_addr()?)?;
    let (peer, addr) = listener.accept()?;
    drop(listener);
    if addr != socket.local_addr()? {
        return Err("Unexpected jump host bridge endpoint".into());
    }
    socket.set_nodelay(true)?;
    link.session.set_blocking(false);
    let mut relay = super::tunnels::Relay::new(peer, channel)?;
    std::thread::Builder::new()
        .name("ssh-jump".into())
        .spawn(move || {
            while let Ok(Some(busy)) = relay.pump(true) {
                if !busy {
                    std::thread::sleep(Duration::from_millis(2))
                }
            }
            drop(link);
        })?;
    Ok(socket)
}

pub fn connect(
    events: Events,
    known: std::sync::Arc<KnownHosts>,
    params: ConnectParams,
) -> AppResult<ConnectOutcome> {
    connect_via(events, known, params, vec![], None)
}

pub fn connect_via(
    events: Events,
    known: std::sync::Arc<KnownHosts>,
    params: ConnectParams,
    hops: Vec<(Host, Option<String>)>,
    accept_for: Option<String>,
) -> AppResult<ConnectOutcome> {
    let started = Instant::now();
    let ConnectParams {
        exchange,
        host,
        secret,
        cols,
        rows,
        accept,
        timeouts,
    } = params;
    host.validate_route()?;
    if !host.jump_ids.iter().eq(hops.iter().map(|(h, _)| &h.id)) {
        return Err("Jump host route is incomplete".into());
    }
    let mut socket = None;
    for (i, (hop, credential)) in hops.iter().enumerate() {
        if !hop.jump_ids.is_empty() && hop.jump_ids != host.jump_ids[..i] {
            return Err(format!("Include the configured route to {} first", hop.name).into());
        }
        let accepted = accept
            .as_ref()
            .filter(|_| accept_for.as_ref() == Some(&hop.id));
        let link = authorize(
            exchange.as_ref(),
            &known,
            hop,
            credential.as_deref(),
            accepted,
            socket,
            timeouts,
        )
        .map_err(|mut e| {
            e.details.get_or_insert_with(|| json!({}))["hop_id"] = json!(hop.id);
            e.message = format!("Jump host {}: {}", hop.name, e.message);
            e
        })?;
        let next = hops.get(i + 1).map(|(h, _)| h).unwrap_or(&host);
        socket = Some(bridge(link, next)?);
    }
    let accepted = accept
        .as_ref()
        .filter(|_| accept_for.as_ref().is_none_or(|id| id == &host.id));
    let Link { session, tcp, .. } = authorize(
        exchange.as_ref(),
        &known,
        &host,
        secret.as_deref(),
        accepted,
        socket,
        timeouts,
    )?;
    // libssh2's own keepalive timer is deliberately left off: while it is armed, every blocking
    // wait is cut short at the next keepalive instead of lasting for the whole session timeout
    // (see `Worker::keepalive`, which sends the keepalives itself).
    let mut channel = session
        .channel_session()
        .map_err(|e| connect_failed(format!("Could not open a session channel: {}", e.message())))
        .map_err(at_stage("shell"))?;
    channel
        .request_pty("xterm-256color", None, Some((cols, rows, 0, 0)))
        .map_err(|e| {
            connect_failed(format!(
                "The server refused the terminal request: {}",
                e.message()
            ))
        })
        .map_err(at_stage("shell"))?;
    if let Some(name) = host.tmux {
        channel.exec(&format!("exec tmux new-session -A -s {name}"))
    } else {
        channel.shell()
    }
    .map_err(|e| {
        connect_failed(format!(
            "The server refused to start a shell: {}",
            e.message()
        ))
    })
    .map_err(at_stage("shell"))?;
    session.set_blocking(false);

    let sid = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::channel();
    let closer = Closer::new(tcp);
    let worker = super::worker::Worker::new(
        events,
        sid.clone(),
        session,
        channel,
        rx,
        closer.clone(),
        timeouts,
    );
    std::thread::Builder::new()
        .name(format!("ssh-{}", &sid[..8]))
        .spawn(move || worker.run())
        .map_err(|e| AppError::other(format!("Could not start the connection thread: {e}")))?;

    Ok(ConnectOutcome {
        session_id: sid,
        latency_ms: started.elapsed().as_millis() as u64,
        tx,
        closer,
    })
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    #[ignore = "requires THE_ONLY_SSH_TEST_PYTHON with Paramiko"]
    fn interactive_loopback() {
        use std::io::{BufRead, BufReader};
        use std::process::{Command, Stdio};
        use std::sync::{Arc, Mutex};
        struct Responder {
            cancel: bool,
            reject: bool,
            log: Mutex<Vec<serde_json::Value>>,
        }
        impl crate::events::EventSink for Responder {
            fn emit_json(&self, _: &str, p: serde_json::Value) {
                let answers = if self.cancel {
                    None
                } else if p["instructions"] == "First round" {
                    Some(vec!["demo".into(), "1234".into()])
                } else {
                    Some(vec![if self.reject { "wrong" } else { "456789" }.into()])
                };
                let _ = crate::interactive::reply(p["id"].as_str().unwrap_or_default(), answers);
                self.log.lock().unwrap().push(p);
            }
        }
        for (mode, cancel, reject) in [
            ("interactive", true, false),
            ("interactive", false, true),
            ("interactive", false, false),
            ("password", false, false),
            ("publickey", false, false),
            #[cfg(unix)]
            ("agent", false, false),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("client");
            let mut server = Command::new(std::env::var("THE_ONLY_SSH_TEST_PYTHON").unwrap())
                .args([
                    "../tests/interactive-sshd.py",
                    if mode == "agent" { "publickey" } else { mode },
                ])
                .arg(&path)
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let mut line = String::new();
            BufReader::new(server.stdout.take().unwrap())
                .read_line(&mut line)
                .unwrap();
            let (port, fingerprint) = line.trim().split_once(' ').unwrap();
            let socket = dir.path().join("agent.sock");
            #[cfg(unix)]
            let _agent = if mode == "agent" {
                struct Agent(std::process::Child);
                impl Drop for Agent {
                    fn drop(&mut self) {
                        let _ = self.0.kill();
                        let _ = self.0.wait();
                    }
                }
                let agent = Agent(
                    Command::new("ssh-agent")
                        .args(["-D", "-a"])
                        .arg(&socket)
                        .stdout(Stdio::null())
                        .spawn()
                        .unwrap(),
                );
                for _ in 0..100 {
                    if socket.exists() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                let other = dir.path().join("other");
                assert!(Command::new("ssh-keygen")
                    .args(["-q", "-t", "ed25519", "-N", "", "-f"])
                    .arg(&other)
                    .status()
                    .unwrap()
                    .success());
                assert!(Command::new("ssh-add")
                    .env("SSH_AUTH_SOCK", &socket)
                    .arg(&other)
                    .arg(&path)
                    .status()
                    .unwrap()
                    .success());
                Some(agent)
            } else {
                None
            };
            let host: Host = serde_json::from_value(json!({
                "agent_socket": socket,
                "id": "demo", "username": "demo", "host": "127.0.0.1",
                "port": port.parse::<u16>().unwrap(),
                "key_path": path,
                "auth": if mode == "publickey" { "key" } else { mode },
                "mfa": mode != "interactive"
            }))
            .unwrap();
            let known = KnownHosts::new(dir.path());
            known
                .record(
                    &host.host,
                    host.port,
                    &HostKey {
                        key_type: "ssh-rsa".into(),
                        fingerprint: fingerprint.into(),
                    },
                )
                .unwrap();
            let events = Arc::new(Responder {
                cancel,
                reject,
                log: Mutex::new(vec![]),
            });
            let exchange = crate::interactive::Exchange {
                events: events.clone(),
                attempt: "trial".into(),
            };
            let result = authorize(
                Some(&exchange),
                &known,
                &host,
                Some("test-primary"),
                None,
                None,
                Timeouts::default(),
            );
            let _ = server.kill();
            let _ = server.wait();
            if cancel {
                assert_eq!(result.err().unwrap().kind, ErrorKind::Cancelled);
            } else if reject {
                assert_eq!(result.err().unwrap().kind, ErrorKind::AuthFailed);
            } else {
                assert!(result.unwrap().session.authenticated());
            }
            let log = events.log.lock().unwrap();
            assert_eq!(log.len(), if cancel { 1 } else { 2 });
            assert_eq!(log[0]["prompts"][0]["echo"], true);
            assert_eq!(log[0]["prompts"][1]["echo"], false);
            assert!(crate::interactive::reply(log[0]["id"].as_str().unwrap(), None).is_err());
        }
    }

    #[test]
    fn resolves_ip_literals_without_dns() {
        let t = Duration::from_secs(1);
        assert_eq!(
            resolve("127.0.0.1", 22, t).unwrap(),
            vec!["127.0.0.1:22".parse().unwrap()]
        );
        assert_eq!(
            resolve("::1", 2222, t).unwrap(),
            vec!["[::1]:2222".parse().unwrap()]
        );
        assert_eq!(
            resolve("[::1]", 22, t).unwrap(),
            vec!["[::1]:22".parse().unwrap()]
        );
        assert_eq!(
            resolve("2001:db8::7", 22, t).unwrap(),
            vec!["[2001:db8::7]:22".parse().unwrap()]
        );
    }

    #[test]
    fn resolves_names_to_every_address() {
        let addrs = resolve("localhost", 22, Duration::from_secs(5)).unwrap();
        assert!(!addrs.is_empty());
        assert!(addrs.iter().all(|a| a.port() == 22 && a.ip().is_loopback()));
    }

    #[test]
    fn unresolvable_names_are_reported() {
        let err = resolve("no-such-host.invalid", 22, Duration::from_secs(10)).unwrap_err();
        assert!(matches!(
            err.kind,
            ErrorKind::ConnectFailed | ErrorKind::Timeout
        ));
    }

    #[test]
    fn tcp_connect_tries_the_next_address() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let open = listener.local_addr().unwrap();
        // A closed port on the loopback fails immediately; the second address works.
        let closed = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap()
        };
        let tcp = tcp_connect(&[closed, open], "test", Timeouts::default()).unwrap();
        assert_eq!(tcp.peer_addr().unwrap(), open);
    }

    #[test]
    fn tcp_connect_reports_failure_when_nothing_listens() {
        let closed = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap()
        };
        let err = tcp_connect(&[closed], "test:1", Timeouts::default()).unwrap_err();
        assert_eq!(err.kind, ErrorKind::ConnectFailed);
        assert!(err.message.contains("test:1"));
    }

    #[test]
    fn preserves_the_innermost_connection_stage() {
        let error = connect_failed("unreachable").with_details(json!({ "os_code": 65 }));
        let error = at_stage("handshake")(at_stage("tcp")(error));
        assert_eq!(error.details, Some(json!({"stage":"tcp", "os_code":65})));
    }

    #[test]
    fn accepted_key_must_match_the_presented_key() {
        let key = HostKey {
            key_type: "ssh-ed25519".into(),
            fingerprint: "SHA256:abc".into(),
        };
        let ok = AcceptedKey {
            fingerprint: "SHA256:abc".into(),
            replace: false,
        };
        let replace = AcceptedKey {
            replace: true,
            ..ok.clone()
        };
        let other = AcceptedKey {
            fingerprint: "SHA256:zzz".into(),
            replace: true,
        };
        assert!(user_accepted(Some(&ok), &key, false));
        assert!(
            !user_accepted(Some(&ok), &key, true),
            "replacing needs an explicit replace"
        );
        assert!(user_accepted(Some(&replace), &key, true));
        assert!(!user_accepted(Some(&other), &key, false));
        assert!(!user_accepted(None, &key, false));
    }

    #[test]
    fn host_key_errors_carry_structured_details() {
        let host = Host {
            id: "1".into(),
            name: "n".into(),
            group: "g".into(),
            host: "example.com".into(),
            port: 2222,
            username: "u".into(),
            auth: "password".into(),
            agent_socket: None,
            key_path: None,
            save_password: false,
            jump_ids: vec![],
            auto_reconnect: false,
            mfa: false,
            production: false,
            tmux: None,
        };
        let key = HostKey {
            key_type: "ssh-ed25519".into(),
            fingerprint: "SHA256:new".into(),
        };
        let e = at_stage("host_key")(unknown_key_error(&host, &key));
        assert_eq!(e.kind, ErrorKind::HostKeyUnknown);
        let d = e.details.unwrap();
        assert_eq!(d["stage"], "host_key");
        assert_eq!(d["host"], "example.com");
        assert_eq!(d["port"], 2222);
        assert_eq!(d["fingerprint"], "SHA256:new");

        let old = KnownKey {
            key_type: Some("ssh-rsa".into()),
            fingerprint: "SHA256:old".into(),
        };
        let e = changed_key_error(&host, &key, &old);
        assert_eq!(e.kind, ErrorKind::HostKeyChanged);
        let d = e.details.unwrap();
        assert_eq!(d["known_fingerprint"], "SHA256:old");
        assert_eq!(d["known_key_type"], "ssh-rsa");
        assert_eq!(d["key_type"], "ssh-ed25519");
    }

    #[test]
    fn key_paths_expand_a_leading_tilde() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(
            expand_home("~/.ssh/id_ed25519"),
            home.join(".ssh/id_ed25519")
        );
        assert_eq!(expand_home("~\\keys\\id"), home.join("keys\\id"));
        assert_eq!(
            expand_home("/abs/key"),
            std::path::PathBuf::from("/abs/key")
        );
        assert_eq!(
            expand_home("~other/key"),
            std::path::PathBuf::from("~other/key")
        );
        assert_eq!(expand_home("rel/key"), std::path::PathBuf::from("rel/key"));
    }

    #[test]
    fn modern_host_and_user_key_algorithms_are_available() {
        // Verifies the crypto backend libssh2 was built with: the WinCNG backend lacks both.
        let session = Session::new().unwrap();
        let algs = session.supported_algs(MethodType::HostKey).unwrap();
        assert!(algs.contains(&"ssh-ed25519"), "{algs:?}");
        assert!(algs.contains(&"ecdsa-sha2-nistp256"), "{algs:?}");
    }

    #[test]
    fn key_type_names_match_openssh() {
        assert_eq!(key_type_name(HostKeyType::Ed25519), "ssh-ed25519");
        assert_eq!(key_type_name(HostKeyType::Rsa), "ssh-rsa");
        assert_eq!(key_type_name(HostKeyType::Ecdsa384), "ecdsa-sha2-nistp384");
        for t in LEGACY_PROBE_TYPES {
            assert!(knownhosts::pinned_algorithms(t).is_some());
        }
    }
}
