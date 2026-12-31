//! Host-key store for SSH connections (trust on first use).
//!
//! `known_hosts.json` maps `host:port` to the key type and the OpenSSH-style SHA-256 fingerprint
//! (`SHA256:<base64>`) of the host key. The store itself never decides to trust anything: callers
//! ask for a [`Verdict`] and only call [`KnownHosts::record`] after the user confirmed the key
//! (first connection) or explicitly chose to replace it (changed key).
//!
//! The file format used up to v0.4.6 was a flat `{"host:port": "<hex sha256>"}` map without a key
//! type. It is still read; entries are upgraded to the current format the next time they are
//! written.
use crate::error::{AppError, AppResult, ErrorKind};
use crate::fsutil;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FILE_NAME: &str = "known_hosts.json";
const FORMAT_VERSION: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KnownKey {
    /// OpenSSH key type such as `ssh-ed25519`; `None` for entries migrated from the old format.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_type: Option<String>,
    /// `SHA256:<base64 without padding>`, the format printed by `ssh-keygen -lf`.
    pub fingerprint: String,
}

/// The key a server presented during the handshake.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HostKey {
    pub key_type: String,
    pub fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// Same key (and type) as on record.
    Match,
    /// The fingerprint matches an entry that has no key type yet; record it to add the type.
    MatchLegacy,
    /// Nothing on record for this host.
    Unknown,
    /// The server presented a different key than the one on record.
    Changed { known: KnownKey },
}

#[derive(Serialize, Deserialize)]
struct FileV2 {
    version: u32,
    hosts: BTreeMap<String, KnownKey>,
}

pub struct KnownHosts {
    path: PathBuf,
    lock: Mutex<()>,
}

/// Normalised map key: lower-case host, IPv6 literals in brackets (`[::1]:22`), like OpenSSH.
pub fn entry_key(host: &str, port: u16) -> String {
    let h = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if h.contains(':') {
        format!("[{h}]:{port}")
    } else {
        format!("{h}:{port}")
    }
}

/// `SHA256:` + unpadded base64 of the raw 32-byte digest of the host key blob.
pub fn fingerprint_sha256(digest: &[u8]) -> String {
    format!(
        "SHA256:{}",
        base64::engine::general_purpose::STANDARD_NO_PAD.encode(digest)
    )
}

/// Host-key algorithm names to offer first when a key of `key_type` is on record, so the server
/// presents the same kind of key again instead of whichever type our default order prefers.
pub fn pinned_algorithms(key_type: &str) -> Option<&'static [&'static str]> {
    Some(match key_type {
        "ssh-ed25519" => &["ssh-ed25519"],
        "ecdsa-sha2-nistp256" => &["ecdsa-sha2-nistp256"],
        "ecdsa-sha2-nistp384" => &["ecdsa-sha2-nistp384"],
        "ecdsa-sha2-nistp521" => &["ecdsa-sha2-nistp521"],
        "ssh-rsa" => &["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"],
        "ssh-dss" => &["ssh-dss"],
        _ => return None,
    })
}

/// Key types to try, in this order, when a legacy entry (no recorded type) does not match the key
/// the server presented by default.
pub const LEGACY_PROBE_TYPES: [&str; 6] = [
    "ssh-rsa",
    "ecdsa-sha2-nistp256",
    "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp521",
    "ssh-ed25519",
    "ssh-dss",
];

fn hex_to_fingerprint(hex: &str) -> Option<String> {
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let bytes: Vec<u8> = (0..32)
        .map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap_or(0))
        .collect();
    Some(fingerprint_sha256(&bytes))
}

fn normalize_legacy_key(raw: &str) -> String {
    match raw.rsplit_once(':') {
        Some((host, port)) => match port.parse::<u16>() {
            Ok(p) => entry_key(host, p),
            Err(_) => raw.to_string(),
        },
        None => raw.to_string(),
    }
}

pub(crate) fn parse(text: &str) -> Result<BTreeMap<String, KnownKey>, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let value: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let Value::Object(map) = &value else {
        return Err("expected a JSON object".into());
    };
    if map.get("version").and_then(Value::as_u64).is_some() && map.contains_key("hosts") {
        let file: FileV2 = serde_json::from_value(value).map_err(|e| e.to_string())?;
        return Ok(file.hosts);
    }
    // Legacy format: { "host:port": "<hex sha256>" }
    let mut hosts = BTreeMap::new();
    for (k, v) in map {
        let Some(hex) = v.as_str() else {
            return Err(format!("unexpected value for {k}"));
        };
        let fingerprint = hex_to_fingerprint(hex).unwrap_or_else(|| hex.to_string());
        hosts.insert(
            normalize_legacy_key(k),
            KnownKey {
                key_type: None,
                fingerprint,
            },
        );
    }
    Ok(hosts)
}

impl KnownHosts {
    pub fn new(dir: &Path) -> Self {
        Self {
            path: dir.join(FILE_NAME),
            lock: Mutex::new(()),
        }
    }

    fn guard(&self) -> std::sync::MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Reads the store. A missing file is empty; an unreadable one is reported so the caller can
    /// decide (reads treat it as empty and fall back to asking the user, writes keep a copy).
    fn read(&self) -> Result<BTreeMap<String, KnownKey>, String> {
        match std::fs::read_to_string(&self.path) {
            Ok(text) => parse(&text),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e.to_string()),
        }
    }

    /// The store is damaged (not valid text or JSON): keep a copy of it, which must succeed, and
    /// start a new one. Used only when about to write.
    fn set_damaged_file_aside(&self) -> AppResult<BTreeMap<String, KnownKey>> {
        fsutil::copy_to_unique_sibling(&self.path, "corrupt").map_err(|e| {
            AppError::new(
                ErrorKind::Io,
                format!(
                    "Could not back up the unreadable {} before replacing it: {e}",
                    self.path.display()
                ),
            )
        })?;
        Ok(BTreeMap::new())
    }

    pub fn lookup(&self, host: &str, port: u16) -> Option<KnownKey> {
        let _g = self.guard();
        self.read().ok()?.get(&entry_key(host, port)).cloned()
    }

    pub fn check(&self, host: &str, port: u16, presented: &HostKey) -> Verdict {
        match self.lookup(host, port) {
            None => Verdict::Unknown,
            Some(known) if known.fingerprint == presented.fingerprint => {
                if known.key_type.is_some() {
                    Verdict::Match
                } else {
                    Verdict::MatchLegacy
                }
            }
            Some(known) => Verdict::Changed { known },
        }
    }

    /// Stores (or replaces) the key for `host:port`. Only call this after the user confirmed it.
    pub fn record(&self, host: &str, port: u16, key: &HostKey) -> AppResult<()> {
        let _g = self.guard();
        let unreadable = |e: &dyn std::fmt::Display| {
            AppError::new(
                ErrorKind::Io,
                format!("Could not read {}: {e}", self.path.display()),
            )
        };
        let mut hosts = match std::fs::read_to_string(&self.path) {
            Ok(text) => match parse(&text) {
                Ok(h) => h,
                Err(_) => self.set_damaged_file_aside()?,
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
                self.set_damaged_file_aside()?
            }
            // A file that cannot be read right now (permissions, a sharing violation) may be
            // perfectly fine: never replace it, the keys in it are what protects the user.
            Err(e) => return Err(unreadable(&e)),
        };
        hosts.insert(
            entry_key(host, port),
            KnownKey {
                key_type: Some(key.key_type.clone()),
                fingerprint: key.fingerprint.clone(),
            },
        );
        let json = serde_json::to_string_pretty(&FileV2 {
            version: FORMAT_VERSION,
            hosts,
        })
        .map_err(|e| AppError::other(e.to_string()))?;
        fsutil::atomic_write(&self.path, json.as_bytes(), None).map_err(|e| {
            AppError::new(
                ErrorKind::Io,
                format!("Could not write {}: {e}", self.path.display()),
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(t: &str, fp: &str) -> HostKey {
        HostKey {
            key_type: t.into(),
            fingerprint: fp.into(),
        }
    }

    #[test]
    fn entry_keys_are_normalised() {
        assert_eq!(entry_key("Example.COM", 22), "example.com:22");
        assert_eq!(entry_key("192.168.1.5", 2222), "192.168.1.5:2222");
        assert_eq!(entry_key("::1", 22), "[::1]:22");
        assert_eq!(entry_key("[::1]", 22), "[::1]:22");
        assert_eq!(entry_key("2001:DB8::7", 22), "[2001:db8::7]:22");
        assert_eq!(entry_key(" host ", 22), "host:22");
    }

    #[test]
    fn fingerprint_matches_openssh_format() {
        // sha256 of the empty string
        let digest: Vec<u8> = (0..32)
            .map(|i| {
                u8::from_str_radix(
                    &"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
                        [i * 2..i * 2 + 2],
                    16,
                )
                .unwrap()
            })
            .collect();
        assert_eq!(
            fingerprint_sha256(&digest),
            "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU"
        );
    }

    #[test]
    fn unknown_then_recorded_then_match() {
        let dir = tempfile::tempdir().unwrap();
        let kh = KnownHosts::new(dir.path());
        let k = key("ssh-ed25519", "SHA256:abc");
        assert_eq!(kh.check("h", 22, &k), Verdict::Unknown);
        kh.record("h", 22, &k).unwrap();
        assert_eq!(kh.check("H", 22, &k), Verdict::Match);
        assert_eq!(kh.check("h", 2222, &k), Verdict::Unknown);
    }

    #[test]
    fn changed_key_is_reported_with_the_old_one_and_can_be_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let kh = KnownHosts::new(dir.path());
        kh.record("h", 22, &key("ssh-ed25519", "SHA256:old"))
            .unwrap();
        let new = key("ssh-rsa", "SHA256:new");
        match kh.check("h", 22, &new) {
            Verdict::Changed { known } => {
                assert_eq!(known.fingerprint, "SHA256:old");
                assert_eq!(known.key_type.as_deref(), Some("ssh-ed25519"));
            }
            other => panic!("unexpected {other:?}"),
        }
        kh.record("h", 22, &new).unwrap();
        assert_eq!(kh.check("h", 22, &new), Verdict::Match);
    }

    #[test]
    fn legacy_file_is_read_converted_and_upgraded_on_record() {
        let dir = tempfile::tempdir().unwrap();
        let hex = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        let legacy = format!(r#"{{ "Example.com:22": "{hex}", "::1:22": "{hex}" }}"#);
        std::fs::write(dir.path().join(FILE_NAME), legacy).unwrap();
        let kh = KnownHosts::new(dir.path());
        let presented = key(
            "ssh-ed25519",
            "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU",
        );
        assert_eq!(
            kh.check("example.com", 22, &presented),
            Verdict::MatchLegacy
        );
        assert_eq!(kh.check("::1", 22, &presented), Verdict::MatchLegacy);
        assert!(matches!(
            kh.check("example.com", 22, &key("ssh-rsa", "SHA256:other")),
            Verdict::Changed { known } if known.key_type.is_none()
        ));
        kh.record("example.com", 22, &presented).unwrap();
        assert_eq!(kh.check("example.com", 22, &presented), Verdict::Match);
        // The other legacy entry survived the rewrite.
        assert_eq!(kh.check("::1", 22, &presented), Verdict::MatchLegacy);
        let text = std::fs::read_to_string(dir.path().join(FILE_NAME)).unwrap();
        assert!(text.contains("\"version\": 2"));
    }

    #[test]
    fn corrupt_file_reads_as_empty_but_is_preserved_on_write() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join(FILE_NAME);
        std::fs::write(&p, "{ not json").unwrap();
        let kh = KnownHosts::new(dir.path());
        let k = key("ssh-ed25519", "SHA256:abc");
        assert_eq!(kh.check("h", 22, &k), Verdict::Unknown);
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "{ not json");
        kh.record("h", 22, &k).unwrap();
        assert_eq!(kh.check("h", 22, &k), Verdict::Match);
        let copies: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .filter(|n| n.contains(".corrupt-"))
            .collect();
        assert_eq!(copies.len(), 1);
        let copy = std::fs::read_to_string(dir.path().join(&copies[0])).unwrap();
        assert_eq!(copy, "{ not json");
    }

    #[cfg(unix)]
    #[test]
    fn a_store_that_cannot_be_read_right_now_is_never_replaced() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join(FILE_NAME);
        let kh = KnownHosts::new(dir.path());
        let first = key("ssh-ed25519", "SHA256:first");
        kh.record("a", 22, &first).unwrap();
        let before = std::fs::read_to_string(&p).unwrap();

        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read_to_string(&p).is_ok() {
            // Running as root: permissions do not stop reads, so there is nothing to test.
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600)).unwrap();
            return;
        }
        let err = kh
            .record("b", 22, &key("ssh-ed25519", "SHA256:second"))
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Io);
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), before);
        assert_eq!(kh.check("a", 22, &first), Verdict::Match);
    }

    #[test]
    fn concurrent_records_do_not_lose_entries() {
        let dir = tempfile::tempdir().unwrap();
        let kh = std::sync::Arc::new(KnownHosts::new(dir.path()));
        let handles: Vec<_> = (0..16)
            .map(|i| {
                let kh = kh.clone();
                std::thread::spawn(move || {
                    kh.record(
                        &format!("host{i}"),
                        22,
                        &key("ssh-ed25519", &format!("SHA256:{i}")),
                    )
                    .unwrap();
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        for i in 0..16 {
            assert!(kh.lookup(&format!("host{i}"), 22).is_some(), "host{i} lost");
        }
    }

    #[test]
    fn pinned_algorithms_cover_all_recordable_types() {
        for t in LEGACY_PROBE_TYPES {
            assert!(pinned_algorithms(t).is_some(), "{t}");
        }
        assert!(pinned_algorithms("ssh-unknown").is_none());
        assert_eq!(pinned_algorithms("ssh-rsa").unwrap()[0], "rsa-sha2-512");
    }
}
