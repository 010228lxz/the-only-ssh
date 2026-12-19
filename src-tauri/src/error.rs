//! Structured errors for Tauri commands.
//!
//! Commands reject with `{ kind, message, details? }`. The frontend decides what to do
//! (open the password dialog, show the host-key dialog, ...) by looking at `kind`; the
//! `message` is English text meant for humans and must never be parsed.
use serde::Serialize;
use serde_json::Value;
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    /// Anything without a more specific kind.
    Other,
    /// The host or session does not exist (any more).
    NotFound,
    /// The session or its connection is gone.
    SessionClosed,
    /// Password authentication needs a password and none was supplied or stored.
    PasswordRequired,
    /// The server rejected the credentials, or the key passphrase is wrong.
    AuthFailed,
    /// The private key file is missing, unreadable or not configured.
    KeyFile,
    /// First connection to a host: the user has to confirm its host key.
    HostKeyUnknown,
    /// The host key differs from the one on record.
    HostKeyChanged,
    /// Name resolution, TCP connect or SSH handshake failed.
    ConnectFailed,
    /// An operation did not finish in time.
    Timeout,
    /// The user cancelled the operation.
    Cancelled,
    /// The destination already exists and the caller did not ask to overwrite it.
    AlreadyExists,
    /// A local data file (hosts.json, known_hosts.json) could not be read.
    DataCorrupt,
    /// A downloaded file failed its integrity check.
    Integrity,
    /// The operation is not available on this platform or for this input.
    Unsupported,
    /// The caller supplied an invalid argument.
    InvalidInput,
    /// Local file system error.
    Io,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    pub kind: ErrorKind,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            details: None,
        }
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Other, message)
    }

    pub fn session_closed() -> Self {
        Self::new(
            ErrorKind::SessionClosed,
            "The session is closed or no longer exists",
        )
    }

    pub fn with_details(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

impl From<String> for AppError {
    fn from(message: String) -> Self {
        Self::other(message)
    }
}

impl From<&str> for AppError {
    fn from(message: &str) -> Self {
        Self::other(message)
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        Self::new(ErrorKind::Io, e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serializes_kind_as_snake_case_and_skips_empty_details() {
        let v = serde_json::to_value(AppError::new(ErrorKind::HostKeyChanged, "changed")).unwrap();
        assert_eq!(
            v,
            json!({ "kind": "host_key_changed", "message": "changed" })
        );
    }

    #[test]
    fn serializes_details() {
        let e =
            AppError::new(ErrorKind::AlreadyExists, "exists").with_details(json!({ "path": "/a" }));
        let v = serde_json::to_value(e).unwrap();
        assert_eq!(v["kind"], "already_exists");
        assert_eq!(v["details"]["path"], "/a");
    }

    #[test]
    fn plain_strings_become_other() {
        let e: AppError = "boom".into();
        assert_eq!(e.kind, ErrorKind::Other);
        assert_eq!(e.to_string(), "boom");
    }
}
