//! Allowlisted server operations. Never interpolate service descriptions, log text or commands.
use super::AppResult;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{ErrorKind, Read},
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Docker,
    Services,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    List,
    Logs,
    Start,
    Stop,
    Restart,
}
#[derive(Deserialize)]
pub struct AdminAction {
    scope: Scope,
    operation: Operation,
    #[serde(default)]
    id: String,
}
impl AdminAction {
    fn command(&self) -> AppResult<String> {
        use Operation::*;
        use Scope::*;
        let id = &self.id;
        if matches!(self.operation, List) {
            return Ok(match self.scope{
            Docker=>"docker ps -a --no-trunc --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}'",
            Services=>"LC_ALL=C systemctl list-units --all --type=service --plain --no-pager --no-legend --full",
        }.into());
        }
        let valid = match self.scope {
            Docker => (12..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_hexdigit()),
            Services => {
                id.ends_with(".service")
                    && id.len() <= 255
                    && !id.starts_with('-')
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"@_.:-".contains(&b))
            }
        };
        if !valid {
            return Err("Unsupported container ID or service name".into());
        }
        let verb = match self.operation {
            Logs => {
                return Ok(match self.scope {
                    Docker => format!("docker logs --tail 150 {id}"),
                    Services => format!("journalctl --no-pager -n 150 -u {id}"),
                })
            }
            Start => "start",
            Stop => "stop",
            Restart => "restart",
            List => unreachable!(),
        };
        Ok(match self.scope {
            Docker => format!("docker {verb} {id}"),
            Services => format!("systemctl --no-ask-password {verb} {id}"),
        })
    }
}
type Reply = oneshot::Sender<AppResult<Value>>;
pub(super) struct Job {
    channel: ssh2::Channel,
    output: Vec<u8>,
    started: Instant,
    reply: Reply,
}
impl Job {
    pub fn start(session: &ssh2::Session, action: AdminAction, reply: Reply) -> Option<Self> {
        let open = || -> AppResult<ssh2::Channel> {
            let cmd = action.command()?;
            let mut ch = session.channel_session().map_err(|e| e.to_string())?;
            ch.handle_extended_data(ssh2::ExtendedData::Merge)
                .map_err(|e| e.to_string())?;
            ch.exec(&cmd).map_err(|e| e.to_string())?;
            Ok(ch)
        };
        match open() {
            Ok(channel) => Some(Self {
                channel,
                output: vec![],
                started: Instant::now(),
                reply,
            }),
            Err(e) => {
                let _ = reply.send(Err(e));
                None
            }
        }
    }
    fn read(&mut self) -> AppResult<Option<Value>> {
        if self.started.elapsed() > Duration::from_secs(45) {
            return Err(
                "Timed out waiting for server response. Refresh to check its status.".into(),
            );
        }
        let mut buf = [0; 16384];
        match self.channel.read(&mut buf) {
            Ok(0) if self.channel.eof() => {
                match self.channel.wait_close() {
                    Err(e) if super::is_eagain(&e) => return Ok(None),
                    Err(e) => return Err(e.to_string().into()),
                    _ => (),
                }
                let text = String::from_utf8_lossy(&self.output);
                if self.channel.exit_status().map_err(|e| e.to_string())? != 0 {
                    return Err(if text.trim().is_empty() {
                        "Server command failed".into()
                    } else {
                        text.chars().take(512).collect::<String>().into()
                    });
                }
                return Ok(Some(json!(text)));
            }
            Ok(n) => self.output.extend_from_slice(&buf[..n]),
            Err(e) if e.kind() == ErrorKind::WouldBlock => (),
            Err(e) => return Err(e.into()),
        }
        if self.output.len() > 524288 {
            return Err("Server output exceeds 512 KiB".into());
        }
        Ok(None)
    }
    pub fn pump(current: &mut Option<Self>) {
        let Some(job) = current else { return };
        let result = match job.read() {
            Ok(None) => return,
            Ok(Some(data)) => Ok(data),
            Err(e) => Err(e),
        };
        let _ = current.take().unwrap().reply.send(result);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_shell_syntax_and_options() {
        for id in [
            "boot;id.service",
            "--help.service",
            "*.service",
            "x\n.service",
            "x$(date).service",
        ] {
            assert!(AdminAction {
                scope: Scope::Services,
                operation: Operation::Logs,
                id: id.into()
            }
            .command()
            .is_err())
        }
        assert!(AdminAction {
            scope: Scope::Docker,
            operation: Operation::Restart,
            id: "nginx".into()
        }
        .command()
        .is_err());
        assert_eq!(
            AdminAction {
                scope: Scope::Services,
                operation: Operation::Start,
                id: "worker@1.service".into()
            }
            .command()
            .unwrap(),
            "systemctl --no-ask-password start worker@1.service"
        );
    }
}
