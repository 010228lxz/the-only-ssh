//! SSH core. One worker thread per connection serves the terminal, SFTP commands, file
//! transfers and the server monitor.
//!
//! * `connect.rs` resolves the address, connects, verifies the host key and authenticates.
//! * `worker.rs` is the worker loop. A non-blocking service pass (`tick`) pumps terminal output,
//!   queued input, the monitor channel, keepalives and commands. Short SFTP commands run
//!   immediately in blocking mode (bounded by the session timeout), also in the gaps between the
//!   chunks of a running transfer, so browsing files works while something is being copied.
//! * `transfer.rs` implements uploads and downloads (temporary file + rename, conflict policy,
//!   recursive folders).
use crate::error::{AppError, ErrorKind};
use serde::{Deserialize, Serialize};
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

mod admin;
mod streams;
pub use streams::StreamAction;
mod connect;
mod tunnels;
pub use admin::AdminAction;
pub use tunnels::TunnelAction;
mod files;
pub use files::FileAction;
mod transfer;
mod worker;

// The integration tests start a real sshd, which only exists on Unix-like systems.
#[cfg(all(test, unix))]
mod tests;

pub use connect::{connect, connect_via, AcceptedKey, ConnectParams, Timeouts};

use crate::error::AppResult;

/// Whether a name received from a server is safe to use as a single local path component.
pub fn check_local_component(name: &str) -> Result<(), &'static str> {
    transfer::check_component(name)
}

/// libssh2 error codes (`LIBSSH2_ERROR_*`) the code reacts to.
pub(crate) mod code {
    pub const SOCKET_SEND: i32 = -7;
    pub const TIMEOUT: i32 = -9;
    pub const SOCKET_DISCONNECT: i32 = -13;
    pub const PASSWORD_EXPIRED: i32 = -15;
    pub const FILE: i32 = -16;
    pub const AUTHENTICATION_FAILED: i32 = -18;
    pub const PUBLICKEY_UNVERIFIED: i32 = -19;
    pub const SOCKET_TIMEOUT: i32 = -30;
    pub const EAGAIN: i32 = -37;
    pub const SOCKET_RECV: i32 = -43;
    pub const BAD_SOCKET: i32 = -45;
    pub const KEYFILE_AUTH_FAILED: i32 = -48;
    // SFTP status codes (`LIBSSH2_FX_*`)
    pub const FX_NO_SUCH_FILE: i32 = 2;
    pub const FX_PERMISSION_DENIED: i32 = 3;
    pub const FX_NO_SUCH_PATH: i32 = 10;
    pub const FX_FILE_ALREADY_EXISTS: i32 = 11;
    pub const FX_NO_SPACE: i32 = 14;
    pub const FX_DIR_NOT_EMPTY: i32 = 18;
    pub const FX_NOT_A_DIRECTORY: i32 = 19;
}

pub(crate) fn is_eagain(e: &ssh2::Error) -> bool {
    e.code() == ssh2::ErrorCode::Session(code::EAGAIN)
}

/// The transport itself is gone (as opposed to one operation failing).
pub(crate) fn is_fatal(e: &ssh2::Error) -> bool {
    matches!(
        e.code(),
        ssh2::ErrorCode::Session(
            code::SOCKET_SEND | code::SOCKET_DISCONNECT | code::SOCKET_RECV | code::BAD_SOCKET
        )
    )
}

pub(crate) fn is_not_found(e: &ssh2::Error) -> bool {
    matches!(
        e.code(),
        ssh2::ErrorCode::SFTP(code::FX_NO_SUCH_FILE | code::FX_NO_SUCH_PATH)
    )
}

/// Turns a libssh2 error into a user-facing one: `context` says what was attempted.
pub(crate) fn sftp_error(context: &str, e: &ssh2::Error) -> AppError {
    use ssh2::ErrorCode::{Session, SFTP};
    let (kind, text) = match e.code() {
        Session(code::TIMEOUT | code::SOCKET_TIMEOUT) => (
            ErrorKind::Timeout,
            "the server did not respond in time".to_string(),
        ),
        Session(
            code::SOCKET_SEND | code::SOCKET_DISCONNECT | code::SOCKET_RECV | code::BAD_SOCKET,
        ) => (
            ErrorKind::SessionClosed,
            "the connection was lost".to_string(),
        ),
        SFTP(code::FX_NO_SUCH_FILE | code::FX_NO_SUCH_PATH) => {
            (ErrorKind::NotFound, "no such file or directory".to_string())
        }
        SFTP(code::FX_PERMISSION_DENIED) => (ErrorKind::Other, "permission denied".to_string()),
        SFTP(code::FX_FILE_ALREADY_EXISTS) => {
            (ErrorKind::AlreadyExists, "already exists".to_string())
        }
        SFTP(code::FX_NO_SPACE) => (ErrorKind::Other, "no space left on the server".to_string()),
        SFTP(code::FX_DIR_NOT_EMPTY) => {
            (ErrorKind::Other, "the directory is not empty".to_string())
        }
        SFTP(code::FX_NOT_A_DIRECTORY) => (ErrorKind::Other, "not a directory".to_string()),
        _ => (ErrorKind::Other, e.message().to_string()),
    };
    AppError::new(kind, format!("{context}: {text}"))
}

pub(crate) fn io_error(context: &str, e: &std::io::Error) -> AppError {
    let kind = match e.kind() {
        std::io::ErrorKind::TimedOut => ErrorKind::Timeout,
        std::io::ErrorKind::NotFound => ErrorKind::NotFound,
        std::io::ErrorKind::AlreadyExists => ErrorKind::AlreadyExists,
        _ => ErrorKind::Io,
    };
    AppError::new(kind, format!("{context}: {e}"))
}

// ---- Public types used by the command layer ----

/// Lets the command layer force-close the socket of a session whose worker is stuck in a
/// blocking call (dead peer), so that disconnecting never waits for a timeout.
#[derive(Clone)]
pub struct Closer {
    tcp: Arc<Mutex<Option<TcpStream>>>,
    finished: Arc<AtomicBool>,
}

impl Closer {
    pub(crate) fn new(tcp: TcpStream) -> Self {
        Self {
            tcp: Arc::new(Mutex::new(Some(tcp))),
            finished: Arc::new(AtomicBool::new(false)),
        }
    }

    fn guard(&self) -> std::sync::MutexGuard<'_, Option<TcpStream>> {
        self.tcp.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Shuts the socket down; any blocked libssh2 call fails immediately.
    pub(crate) fn abort(&self) {
        if let Some(tcp) = self.guard().as_ref() {
            let _ = tcp.shutdown(Shutdown::Both);
        }
    }

    pub fn is_finished(&self) -> bool {
        self.finished.load(Ordering::Acquire)
    }

    /// Called by the worker when it is done: releases the socket handle.
    pub(crate) fn finish(&self) {
        self.guard().take();
        self.finished.store(true, Ordering::Release);
    }
}

pub struct ConnectOutcome {
    pub session_id: String,
    pub latency_ms: u64,
    pub tx: Sender<Cmd>,
    pub closer: Closer,
}

pub struct SessionHandle {
    pub tx: Sender<Cmd>,
    pub host_id: String,
    closer: Closer,
}

impl SessionHandle {
    pub fn new(outcome_tx: Sender<Cmd>, closer: Closer, host_id: String) -> Self {
        Self {
            tx: outcome_tx,
            host_id,
            closer,
        }
    }

    /// Asks the worker to disconnect gracefully; if it has not finished after a few seconds
    /// (for example because it is blocked on a dead connection) the socket is closed under it.
    pub fn close(&self) {
        let _ = self.tx.send(Cmd::Disconnect);
        let closer = self.closer.clone();
        std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if closer.is_finished() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            closer.abort();
        });
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    /// A directory, or a symbolic link that resolves to a directory.
    pub is_dir: bool,
    pub is_symlink: bool,
    /// A symbolic link whose target type was not looked up (the listing's lookup budget ran out).
    pub link_unresolved: bool,
    pub size: u64,
    pub mtime: u64,
    pub perm: u32,
    pub uid: u32,
    pub gid: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListResult {
    pub path: String,
    pub entries: Vec<FileEntry>,
    /// Entries left out because their names cannot be represented (not valid UTF-8; Windows only).
    pub skipped: u32,
}

/// Result of looking up a remote path without following a final symbolic link.
#[derive(Debug, Clone, Serialize)]
pub struct RemoteStat {
    /// A directory, or a symbolic link that resolves to a directory.
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub mtime: u64,
}

/// What to do when a transfer destination already exists.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    /// Fail with `already_exists` (the UI asks the user first).
    #[default]
    Fail,
    Overwrite,
    /// Continue a local partial file explicitly selected by the user.
    Resume,
    /// Fail without offering a retry against a temporary staging path.
    Strict,
    /// Leave existing files alone (folder merges).
    Skip,
}

#[derive(Clone, Deserialize)]
pub struct RelayFile {
    pub path: String,
    pub size: u64,
    pub mtime: u64,
}

pub enum Cmd {
    Relay {
        source: Sender<Cmd>,
        file: RelayFile,
        remote: String,
        task_id: String,
        policy: ConflictPolicy,
    },
    RelayRead {
        file: RelayFile,
        offset: u64,
        reply: Sender<AppResult<(Vec<u8>, u32)>>,
    },
    Stream {
        id: String,
        action: StreamAction,
        reply: oneshot::Sender<AppResult<()>>,
    },
    StopStream {
        id: String,
    },
    Tunnel {
        action: TunnelAction,
        reply: oneshot::Sender<AppResult<serde_json::Value>>,
    },
    Admin {
        action: AdminAction,
        reply: oneshot::Sender<AppResult<serde_json::Value>>,
    },

    File {
        action: FileAction,
        reply: oneshot::Sender<AppResult<serde_json::Value>>,
    },
    Input {
        data: Vec<u8>,
        reply: oneshot::Sender<AppResult<()>>,
    },
    Resize(u32, u32),
    List {
        path: String,
        reply: oneshot::Sender<AppResult<ListResult>>,
    },
    Stat {
        paths: Vec<String>,
        reply: oneshot::Sender<AppResult<Vec<Option<RemoteStat>>>>,
    },
    Mkdir {
        path: String,
        reply: oneshot::Sender<AppResult<()>>,
    },
    Remove {
        path: String,
        is_dir: bool,
        reply: oneshot::Sender<AppResult<()>>,
    },
    Download {
        remote: String,
        local: String,
        task_id: String,
        policy: ConflictPolicy,
        stage: Option<Arc<crate::staging::Stage>>,
    },
    Upload {
        local: String,
        remote: String,
        task_id: String,
        policy: ConflictPolicy,
        stage: Option<Arc<crate::staging::Stage>>,
    },
    Cancel {
        task_id: String,
    },
    MonitorStart,
    MonitorStop,
    Disconnect,
}

/// Why a session ended; reported to the UI in `term:closed`.
#[derive(Debug, Clone)]
pub enum CloseReason {
    /// The user closed it.
    User,
    /// The remote shell exited or the server closed the channel.
    RemoteClosed,
    /// Transport failure (reset, keepalive failure, ...).
    ConnectionLost(String),
    /// A bug (panic) in the worker.
    Internal(String),
}

impl CloseReason {
    fn payload(&self) -> (&'static str, Option<String>) {
        match self {
            CloseReason::User => ("user", None),
            CloseReason::RemoteClosed => ("remote_closed", None),
            CloseReason::ConnectionLost(m) => ("connection_lost", Some(m.clone())),
            CloseReason::Internal(m) => ("internal_error", Some(m.clone())),
        }
    }
}

// ---- Event payloads ----

#[derive(Clone, Serialize)]
pub(crate) struct TermData<'a> {
    pub session_id: &'a str,
    pub data: String, // base64
}

#[derive(Clone, Serialize)]
pub(crate) struct TermClosed<'a> {
    pub session_id: &'a str,
    pub reason: &'static str,
    pub message: Option<String>,
}

#[derive(Clone, Serialize)]
pub(crate) struct RetryTransfer<'a> {
    pub session_id: &'a str,
    pub remote: &'a str,
    pub local: &'a str,
    pub conflict: &'a str,
}

#[derive(Clone, Serialize)]
pub(crate) struct UploadTarget<'a> {
    pub session_id: &'a str,
    pub remote: &'a str,
}

#[derive(Clone, Serialize)]
pub(crate) struct Progress<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry: Option<RetryTransfer<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uploaded: Option<UploadTarget<'a>>,
    pub task_id: &'a str,
    pub name: &'a str,
    pub kind: &'a str,
    pub transferred: u64,
    pub total: u64,
    pub done: bool,
    pub error: Option<String>,
    pub error_kind: Option<ErrorKind>,
    /// Items that were not transferred (special files, symbolic links, existing files...), capped.
    pub skipped: Vec<String>,
    pub skipped_total: u32,
}

#[derive(Clone, Serialize)]
pub(crate) struct MonitorPayload<'a> {
    pub session_id: &'a str,
    pub stats: crate::monitor::MonitorStats,
}

#[derive(Clone, Serialize)]
pub(crate) struct MonitorError<'a> {
    pub session_id: &'a str,
    pub error: String,
}

pub(crate) fn join_remote(base: &str, name: &str) -> String {
    if base.ends_with('/') {
        format!("{base}{name}")
    } else {
        format!("{base}/{name}")
    }
}

/// ssh2 rewrites every `\` of a remote path to `/` on Windows, so a remote name that really
/// contains a backslash cannot be addressed there: the operation would act on a different file.
/// Such paths are refused instead.
pub(crate) fn check_remote_path(path: &str) -> AppResult<()> {
    check_remote_path_for(path, cfg!(windows))
}

fn check_remote_path_for(path: &str, windows: bool) -> AppResult<()> {
    if windows && path.contains('\\') {
        return Err(AppError::new(
            ErrorKind::InvalidInput,
            format!("{path}: a backslash cannot be used in remote paths on Windows"),
        ));
    }
    Ok(())
}

pub(crate) fn file_name(path: &str) -> String {
    let trimmed = path.trim_end_matches(['/', '\\']);
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(path)
        .to_string()
}

#[cfg(test)]
mod path_tests {
    use super::*;

    #[test]
    fn backslashes_are_refused_in_remote_paths_on_windows_only() {
        assert!(check_remote_path_for("/home/u/logs\\app.log", false).is_ok());
        let err = check_remote_path_for("/home/u/logs\\app.log", true).unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert!(check_remote_path_for("/home/u/logs/app.log", true).is_ok());
    }
}
