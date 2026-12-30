//! Finite searches and long-lived file followers share the worker's nonblocking
//! service loop with bounded, non-interactive jobs. Only Run takes a shell command.
use super::{check_remote_path, is_eagain, AppResult};
use crate::events::Events;
use serde::Deserialize;
use serde_json::{json, Value};
use ssh2::{Channel, Session};
use std::io::{ErrorKind, Read};
use std::time::{Duration, Instant};

const MAX_JOBS: usize = 4;
const LIMIT: usize = 1000;
const MAX_RECORD: usize = 64 * 1024;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StreamAction {
    Run {
        text: String,
    },
    Git {
        path: String,
        #[serde(flatten)]
        read: GitRead,
    },
    InstallKey {
        fingerprint: String,
        name: String,
    },
    Tail {
        path: String,
        sudo: bool,
    },
    Search {
        path: String,
        query: String,
        content: bool,
        regex: bool,
        sensitive: bool,
        include: String,
        exclude: String,
    },
}

#[derive(Clone, Copy, PartialEq)]
enum Format {
    Result,
    Names,
    Matches,
    Lines,
}

fn command(argv: &[&str]) -> AppResult<String> {
    let mut args = Vec::new();
    for arg in argv {
        if arg.len() > 4096 || arg.contains(['\0', '\r', '\n']) {
            return Err("Invalid or oversized remote argument".into());
        }
        args.push(format!("'{}'", arg.replace('\'', "'\"'\"'")));
    }
    Ok(args.join(" "))
}

// The shell script is constant. User input is passed exclusively as positional
// arguments. Null-separated paths allow colons and newlines in result names.
const CONTENT: &str = r#"if command -v rg >/dev/null 2>&1; then exec rg --no-config --hidden --no-ignore --no-heading --color never -nH0 -g "$3" -g "!**/.git/**" -g "!$4" $5 $6 -- "$2" "$1"; else exec grep -rInH --null --exclude-dir=.git --include="$3" --exclude="$4" --exclude-dir="$4" "$7" $6 -- "$2" "$1"; fi"#;
const FIND_REGEX: &str = r#"root=$1; shift; if find -E /dev/null -print >/dev/null 2>&1; then exec find -E "$root" "$@"; else exec find "$root" -regextype posix-extended "$@"; fi"#;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum GitRead {
    Root,
    Status,
    Log,
    Stash,
    Remotes,
    Diff { file: String, staged: bool },
    Commit { hash: String },
}

fn git(path: &str, op: &GitRead) -> AppResult<String> {
    check_remote_path(path)?;
    if !path.starts_with('/') {
        return Err("Choose an absolute repository folder".into());
    }
    let mut args = vec![
        "env",
        "GIT_OPTIONAL_LOCKS=0",
        "GIT_TERMINAL_PROMPT=0",
        "GIT_NO_LAZY_FETCH=1",
        "git",
        "--no-pager",
        "--literal-pathspecs",
        "-c",
        "color.ui=false",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-C",
        path,
    ];
    match op {
        GitRead::Root => args.extend(["rev-parse", "--show-toplevel"]),
        GitRead::Status => args.extend([
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--ignore-submodules=all",
            "--no-renames",
        ]),
        GitRead::Log => args.extend([
            "log",
            "-30",
            "--no-show-signature",
            "--format=%H%x09%as%x09%s",
            "--",
        ]),
        GitRead::Stash => args.extend(["stash", "list", "-30"]),
        GitRead::Remotes => args.push("remote"),
        GitRead::Commit { hash } => {
            if !matches!(hash.len(), 40 | 64) || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("Invalid commit ID".into());
            }
            args.extend([
                "show",
                "--no-ext-diff",
                "--no-textconv",
                "--no-show-signature",
                "--format=medium",
                "--ignore-submodules=all",
                hash,
                "--",
            ]);
        }
        GitRead::Diff { file, staged } => {
            if file.is_empty() || file.starts_with('/') || file.split('/').any(|s| s == "..") {
                return Err("Invalid repository file".into());
            }
            args.extend([
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--ignore-submodules=all",
            ]);
            if *staged {
                args.push("--cached");
            }
            args.extend(["--", file]);
        }
    }
    command(&args)
}

// The only data passed to the installer is the canonical public key and type.
const INSTALL: &str = r#"set -eu; umask 077; cd "$HOME"; test ! -L .ssh; mkdir -p .ssh; chmod 700 .ssh; cd .ssh; test ! -L authorized_keys; if test -e authorized_keys; then test -f authorized_keys; else touch authorized_keys; fi; chmod 600 authorized_keys; if grep -Fq -- "$1" authorized_keys; then echo 'Already installed'; else printf '\n%s\n' "$1" >> authorized_keys; echo 'Installed'; fi"#;

impl StreamAction {
    fn build(&self) -> AppResult<(String, Format)> {
        let path = match self {
            Self::Run { text } => {
                if text.trim().is_empty() || text.chars().any(char::is_control) {
                    return Err("Enter one shell command".into());
                }
                return Ok((command(&["sh", "-c", text])?, Format::Result));
            }
            Self::Git { path, read } => return Ok((git(path, read)?, Format::Result)),
            Self::InstallKey { name, fingerprint } => {
                return Ok((
                    command(&[
                        "sh",
                        "-c",
                        INSTALL,
                        "install",
                        &crate::keys::install_key(name, fingerprint)?,
                    ])?,
                    Format::Result,
                ))
            }
            Self::Tail { path, .. } | Self::Search { path, .. } => path,
        };
        check_remote_path(path)?;
        if !path.starts_with('/') || path.split('/').any(|p| p == "..") {
            return Err("Choose an absolute remote path".into());
        }
        match self {
            Self::Run { .. } | Self::Git { .. } | Self::InstallKey { .. } => unreachable!(),
            Self::Tail { path, sudo } => {
                let mut args = vec![];
                if *sudo {
                    args.extend(["sudo", "-n", "--"]);
                }
                args.extend(["tail", "-n", "200", "-F", "--", path]);
                Ok((command(&args)?, Format::Lines))
            }
            Self::Search {
                path,
                query,
                content,
                regex,
                sensitive,
                include,
                exclude,
            } => {
                if query.is_empty() || query.len() > 1024 {
                    return Err("Enter a search pattern up to 1024 bytes".into());
                }
                let include = if include.is_empty() { "*" } else { include };
                let exclude = if exclude.is_empty() { ".git" } else { exclude };
                if *content {
                    // Only the optional switches (fixed here, never user input)
                    // are expanded unquoted by sh, so an empty switch disappears.
                    return Ok((
                        command(&[
                            "nice",
                            "-n",
                            "10",
                            "sh",
                            "-c",
                            CONTENT,
                            "search",
                            path,
                            query,
                            include,
                            exclude,
                            if *regex { "" } else { "-F" },
                            if *sensitive { "" } else { "-i" },
                            if *regex { "-E" } else { "-F" },
                        ])?,
                        Format::Matches,
                    ));
                }
                let mut args: Vec<&str> = vec!["nice", "-n", "10"];
                if *regex {
                    args.extend(["sh", "-c", FIND_REGEX, "search"]);
                } else {
                    args.push("find");
                }
                args.push(path);
                let pattern = if *regex {
                    format!(".*/({query})")
                } else {
                    query.clone()
                };
                let test = match (regex, sensitive) {
                    (true, true) => "-regex",
                    (true, false) => "-iregex",
                    (false, true) => "-name",
                    (false, false) => "-iname",
                };
                args.extend([
                    "(", "-name", ".git", "-o", "-name", exclude, ")", "-prune", "-o", "-name",
                    include, test, &pattern, "-print0",
                ]);
                Ok((command(&args)?, Format::Names))
            }
        }
    }
}

struct Job {
    id: String,
    channel: Channel,
    format: Format,
    started: Instant,
    pending: Vec<u8>,
    errors: Vec<u8>,
    count: usize,
    status: Option<i32>,
    truncated: bool,
}

impl Job {
    fn decode(&mut self, chunk: &[u8]) -> AppResult<Vec<Value>> {
        self.pending.extend_from_slice(chunk);
        let mut rows = Vec::new();
        let mut pos = 0;
        loop {
            let bytes = &self.pending[pos..];
            let delimiter = if self.format == Format::Lines {
                b'\n'
            } else {
                0
            };
            let Some(end) = bytes.iter().position(|&c| c == delimiter) else {
                break;
            };
            let field = &bytes[..end];
            let mut len = end + 1;
            if self.format == Format::Lines {
                rows.push(json!({"text":String::from_utf8_lossy(field).trim_end_matches('\r')}));
            } else {
                let path = std::str::from_utf8(field).map_err(|_| "Non-UTF-8 search path")?;
                if !path.starts_with('/') || path.split('/').any(|p| p == "..") {
                    return Err("Unexpected search result path".into());
                }
                if self.format == Format::Matches {
                    let rest = &bytes[len..];
                    let Some(n) = rest.iter().position(|&c| c == b'\n') else {
                        break;
                    };
                    let line = String::from_utf8_lossy(&rest[..n]);
                    let (number, text) = line.split_once(':').ok_or("Invalid search output")?;
                    rows.push(json!({"path":path,"line":number.parse::<u64>().map_err(|_|"Invalid line number")?,
                        "text":text.chars().take(512).collect::<String>()}));
                    len += n + 1;
                } else {
                    rows.push(json!({"path":path}));
                }
                self.count += 1;
            }
            pos += len;
            if self.count == LIMIT {
                break;
            }
        }
        self.pending.drain(..pos);
        if self.pending.len() > MAX_RECORD {
            return Err("A remote line exceeds 64 KiB".into());
        }
        Ok(rows)
    }

    fn poll(&mut self, events: &Events, sid: &str) -> AppResult<bool> {
        if self.format != Format::Lines && self.started.elapsed() >= Duration::from_secs(30) {
            return Err(if self.format == Format::Result {
                "Command timed out after 30 seconds"
            } else {
                "Search timed out after 30 seconds"
            }
            .into());
        }
        let mut buf = [0; 16384];
        let mut stderr_pending = false;
        match self.channel.stderr().read(&mut buf) {
            Ok(n) => {
                let diagnostic = &buf[..n.min(2048)];
                if n > 0 && self.format == Format::Lines {
                    events.emit_json("exec:stream",json!({"sessionId":sid,"id":self.id,"warning":String::from_utf8_lossy(diagnostic)}));
                }
                let room = if self.format == Format::Result {
                    65536
                } else {
                    2048
                } - self.errors.len();
                self.errors.extend_from_slice(&buf[..n.min(room)]);
                stderr_pending = n > 0;
                if self.format == Format::Result && n > room {
                    self.truncated = true;
                    return Ok(true);
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => (),
            Err(e) => return Err(e.into()),
        }
        match self.channel.read(&mut buf) {
            Ok(0) if self.channel.eof() && !stderr_pending => {
                match self.channel.wait_close() {
                    Err(e) if is_eagain(&e) => return Ok(false),
                    Err(e) => return Err(e.to_string().into()),
                    Ok(()) => (),
                }
                let status = self.channel.exit_status().map_err(|e| e.to_string())?;
                if self.format == Format::Result {
                    self.status = Some(status);
                    return Ok(true);
                }
                if status != 0
                    && !(status == 1 && self.format == Format::Matches && self.errors.is_empty())
                {
                    let error = String::from_utf8_lossy(&self.errors);
                    return Err(if error.trim().is_empty() {
                        format!("Remote command exited with status {status}")
                    } else {
                        error.trim().to_owned()
                    }
                    .into());
                }
                if self.format != Format::Lines && !self.pending.is_empty() {
                    return Err("Incomplete search output".into());
                }
                Ok(true)
            }
            Ok(n) => {
                if self.format == Format::Result {
                    let room = 512 * 1024 - self.pending.len();
                    self.pending.extend_from_slice(&buf[..room.min(n)]);
                    self.truncated = n > room;
                    return Ok(self.truncated);
                }
                let rows = self.decode(&buf[..n])?;
                if !rows.is_empty() {
                    events.emit_json(
                        "exec:stream",
                        json!({"sessionId":sid,"id":self.id,"rows":rows}),
                    );
                }
                Ok(self.count == LIMIT)
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => Ok(false),
            Err(e) => Err(e.into()),
        }
    }

    fn finish(&mut self, events: &Events, sid: &str, error: Option<String>) {
        let _ = self.channel.close();
        if self.format == Format::Result {
            events.emit_json(
                "exec:stream",
                json!({"sessionId":sid,"id":self.id,"done":true,"error":error,
                "result":{"status":self.status,"stdout":String::from_utf8_lossy(&self.pending),
                "stderr":String::from_utf8_lossy(&self.errors),"truncated":self.truncated}}),
            );
            return;
        }
        events.emit_json("exec:stream",json!({"sessionId":sid,"id":self.id,"done":true,"limited":self.count==LIMIT,"error":error}));
    }
}

#[derive(Default)]
pub(super) struct Streams(Vec<Job>);
impl Streams {
    pub fn start(&mut self, session: &Session, id: String, action: StreamAction) -> AppResult<()> {
        if self.0.len() >= MAX_JOBS {
            return Err("Four streams are already active on this session".into());
        }
        if id.is_empty() || id.len() > 80 || self.0.iter().any(|job| job.id == id) {
            return Err("Invalid or duplicate stream ID".into());
        }
        let (cmd, format) = action.build()?;
        let mut channel = session.channel_session().map_err(|e| e.to_string())?;
        channel.exec(&cmd).map_err(|e| e.to_string())?;
        if format == Format::Result {
            channel.send_eof().map_err(|e| e.to_string())?;
        }
        self.0.push(Job {
            id,
            channel,
            format,
            started: Instant::now(),
            pending: vec![],
            errors: vec![],
            count: 0,
            status: None,
            truncated: false,
        });
        Ok(())
    }

    pub fn stop(&mut self, events: &Events, sid: &str, id: Option<&str>) {
        self.0.retain_mut(|job| {
            if id.is_some_and(|id| id != job.id) {
                return true;
            }
            job.finish(events, sid, id.is_none().then(|| "Session closed".into()));
            false
        });
    }

    pub fn pump(&mut self, events: &Events, sid: &str) {
        self.0.retain_mut(|job| {
            let result = job.poll(events, sid);
            if matches!(result, Ok(false)) {
                return true;
            }
            job.finish(events, sid, result.err().map(|e| e.message));
            false
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_request_keeps_paths_literal() {
        let action = serde_json::from_str::<StreamAction>(
            r#"{"kind":"git","op":"diff","file":"--odd name","path":"/tmp","staged":true}"#,
        )
        .unwrap();
        let (cmd, _) = action.build().unwrap();
        assert!(cmd.ends_with("'--cached' '--' '--odd name'"));
    }

    #[cfg(unix)]
    #[test]
    fn installs_public_key_once_and_refuses_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let home = tempfile::tempdir().unwrap();
        let install = || {
            std::process::Command::new("sh")
                .args(["-c", INSTALL, "install", "ssh-ed25519 test"])
                .env("HOME", home.path())
                .output()
                .unwrap()
                .status
                .success()
        };
        assert!(install());
        assert!(install());
        let folder = home.path().join(".ssh");
        let keys = folder.join("authorized_keys");
        assert_eq!(
            std::fs::read_to_string(&keys).unwrap().trim(),
            "ssh-ed25519 test"
        );
        assert_eq!(
            folder.metadata().unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(keys.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        let other = folder.join("other");
        std::fs::rename(&keys, &other).unwrap();
        symlink(&other, &keys).unwrap();
        assert!(!install());
    }

    #[test]
    fn quotes_paths_and_search_arguments_once() {
        assert_eq!(
            command(&["grep", "--", "it's $HOME; echo", "/two words"]).unwrap(),
            r#"'grep' '--' 'it'"'"'s $HOME; echo' '/two words'"#
        );
        assert!(command(&["tail", "a\nb"]).is_err());
        assert!(StreamAction::Tail {
            path: "-n".into(),
            sudo: false
        }
        .build()
        .is_err());
    }
}
