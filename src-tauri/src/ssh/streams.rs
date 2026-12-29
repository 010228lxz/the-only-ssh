//! Finite searches and long-lived file followers share the worker's nonblocking
//! service loop. Only typed operations cross IPC. No arbitrary shell programs.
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

impl StreamAction {
    fn build(&self) -> AppResult<(String, Format)> {
        let path = match self {
            Self::Tail { path, .. } | Self::Search { path, .. } => path,
        };
        check_remote_path(path)?;
        if !path.starts_with('/') || path.split('/').any(|p| p == "..") {
            return Err("Choose an absolute remote path".into());
        }
        match self {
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
            return Err("Search timed out after 30 seconds".into());
        }
        let mut buf = [0; 16384];
        match self.channel.stderr().read(&mut buf) {
            Ok(n) => {
                let diagnostic = &buf[..n.min(2048)];
                if n > 0 && self.format == Format::Lines {
                    events.emit_json("exec:stream",json!({"sessionId":sid,"id":self.id,"warning":String::from_utf8_lossy(diagnostic)}));
                }
                self.errors
                    .extend_from_slice(&buf[..n.min(2048 - self.errors.len())]);
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => (),
            Err(e) => return Err(e.into()),
        }
        match self.channel.read(&mut buf) {
            Ok(0) if self.channel.eof() => {
                match self.channel.wait_close() {
                    Err(e) if is_eagain(&e) => return Ok(false),
                    Err(e) => return Err(e.to_string().into()),
                    Ok(()) => (),
                }
                let status = self.channel.exit_status().map_err(|e| e.to_string())?;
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
        self.0.push(Job {
            id,
            channel,
            format,
            started: Instant::now(),
            pending: vec![],
            errors: vec![],
            count: 0,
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
