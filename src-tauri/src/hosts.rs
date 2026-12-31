//! Saved hosts (`hosts.json`) and their credentials in the OS keychain.
//!
//! Reading never modifies anything. Every change is a locked read-modify-write that replaces the
//! file atomically, so concurrent commands cannot lose each other's updates and a crash cannot
//! leave a half-written list behind. A `hosts.json` that cannot be parsed is reported to the
//! caller and kept: it is only replaced after a copy of it has been put next to it.
use crate::error::{AppError, AppResult, ErrorKind};
use crate::fsutil;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

pub const DEFAULT_GROUP: &str = "Default";
/// Group name written by releases that had a Chinese UI. Spelled with escapes so that the
/// source stays free of CJK characters; it is mapped to [`DEFAULT_GROUP`] whenever hosts are loaded.
const LEGACY_DEFAULT_GROUP: &str = "\u{9ed8}\u{8ba4}\u{5206}\u{7ec4}";
#[cfg(any(windows, target_os = "macos"))]
const SERVICE: &str = "The Only SSH";
const FILE_NAME: &str = "hosts.json";

fn default_group() -> String {
    DEFAULT_GROUP.to_string()
}

fn default_port() -> u16 {
    22
}

fn default_auth() -> String {
    "password".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Host {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_group")]
    pub group: String,
    pub host: String,
    #[serde(default = "default_port")]
    pub port: u16,
    pub username: String,
    /// "password" | "key" | "agent" | "interactive"
    #[serde(default = "default_auth")]
    pub auth: String,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_socket: Option<String>,
    #[serde(default)]
    pub save_password: bool,
    #[serde(default)]
    pub jump_ids: Vec<String>,
    #[serde(default)]
    pub auto_reconnect: bool,
    #[serde(default)]
    pub mfa: bool,
    #[serde(default)]
    pub production: bool,
    #[serde(default)]
    pub tmux: Option<String>,
}

/// What makes two saved hosts "the same connection". Different private keys or authentication
/// methods for the same address, user and port are different entries (for example several
/// `~/.ssh/config` aliases that share a HostName but use different IdentityFiles).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    host: String,
    port: u16,
    username: String,
    auth: String,
    jump_ids: Vec<String>,
    key_path: Option<String>,
}

fn normalize_path_for_identity(p: &str) -> String {
    let p = p.trim().replace('\\', "/");
    if cfg!(windows) {
        p.to_lowercase()
    } else {
        p
    }
}

impl Host {
    pub fn validate_route(&self) -> AppResult<()> {
        if self.jump_ids.len() > 4
            || self
                .jump_ids
                .iter()
                .enumerate()
                .any(|(i, id)| id.is_empty() || id == &self.id || self.jump_ids[..i].contains(id))
        {
            return Err("Choose up to four distinct jump hosts, excluding the destination".into());
        }
        if self.tmux.as_ref().is_some_and(|n| {
            n.is_empty()
                || n.len() > 64
                || n.starts_with('-')
                || !n
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        }) {
            return Err("Use a tmux name of 1–64 letters, numbers, underscores or hyphens without a leading hyphen".into());
        }
        Ok(())
    }
    pub fn uses_key(&self) -> bool {
        self.auth == "key"
    }

    pub fn identity(&self) -> Identity {
        let uses_key = self.uses_key();
        Identity {
            host: self.host.trim().to_ascii_lowercase(),
            port: self.port,
            username: self.username.trim().to_string(),
            auth: self.auth.clone(),
            jump_ids: self.jump_ids.clone(),
            key_path: if self.auth == "agent" {
                self.agent_socket.clone()
            } else if uses_key {
                self.key_path
                    .as_deref()
                    .map(normalize_path_for_identity)
                    .filter(|p| !p.is_empty())
            } else {
                None
            },
        }
    }
}

pub fn normalize_group(group: &str) -> String {
    let g = group.trim();
    if g.is_empty() || g == LEGACY_DEFAULT_GROUP {
        DEFAULT_GROUP.to_string()
    } else {
        g.to_string()
    }
}

pub fn config_dir() -> PathBuf {
    dirs::config_dir()
        .expect("Cannot locate the user configuration folder")
        .join("The Only SSH")
}

// ---- Credentials ----

pub trait SecretStore: Send + Sync {
    fn get(&self, host_id: &str) -> Option<String>;
    fn set(&self, host_id: &str, secret: &str) -> AppResult<()>;
    fn delete(&self, host_id: &str) -> AppResult<()>;
}

/// Windows Credential Manager / macOS Keychain (service name `The Only SSH`, account = host id).
/// On other platforms there is no backend and secrets are simply not remembered.
pub struct OsKeychain;

#[cfg(any(windows, target_os = "macos"))]
impl SecretStore for OsKeychain {
    fn get(&self, host_id: &str) -> Option<String> {
        keyring::Entry::new(SERVICE, host_id)
            .ok()?
            .get_password()
            .ok()
    }

    fn set(&self, host_id: &str, secret: &str) -> AppResult<()> {
        keyring::Entry::new(SERVICE, host_id)
            .and_then(|entry| entry.set_password(secret))
            .map_err(|e| {
                AppError::other(format!(
                    "Could not save the credential in the system credential store: {e}"
                ))
            })
    }

    fn delete(&self, host_id: &str) -> AppResult<()> {
        match keyring::Entry::new(SERVICE, host_id).and_then(|entry| entry.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("Could not remove the saved credential. Check system credential store access and try again. The profile was left unchanged.".into()),
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
impl SecretStore for OsKeychain {
    fn get(&self, _host_id: &str) -> Option<String> {
        None
    }

    fn set(&self, _host_id: &str, _secret: &str) -> AppResult<()> {
        Err(AppError::new(
            ErrorKind::Unsupported,
            "This platform has no credential store; the password cannot be remembered",
        ))
    }

    fn delete(&self, _host_id: &str) -> AppResult<()> {
        Ok(())
    }
}

// ---- Host list ----

pub struct HostStore {
    dir: PathBuf,
    lock: Mutex<()>,
    secrets: Arc<dyn SecretStore>,
}

fn corrupt_error(path: &std::path::Path, detail: &str) -> AppError {
    AppError::new(
        ErrorKind::DataCorrupt,
        format!(
            "{} could not be read ({detail}). The file was left untouched. Fix or delete it to start over; \
             if you save a connection in the meantime, a copy of the unreadable file is kept next to it.",
            path.display()
        ),
    )
}

/// Index of the existing host that `candidate` duplicates (same identity), if any.
pub fn find_duplicate(all: &[Host], candidate: &Host) -> Option<usize> {
    let id = candidate.identity();
    all.iter().position(|h| h.identity() == id)
}

impl HostStore {
    pub fn new(dir: PathBuf, secrets: Arc<dyn SecretStore>) -> Self {
        Self {
            dir,
            lock: Mutex::new(()),
            secrets,
        }
    }

    pub fn path(&self) -> PathBuf {
        self.dir.join(FILE_NAME)
    }

    fn guard(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn read_locked(&self) -> AppResult<Vec<Host>> {
        let path = self.path();
        let text = match std::fs::read_to_string(&path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
                return Err(corrupt_error(&path, "it is not valid UTF-8 text"))
            }
            Err(e) => {
                return Err(AppError::new(
                    ErrorKind::Io,
                    format!("Could not read {}: {e}", path.display()),
                ))
            }
        };
        let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
        if text.trim().is_empty() {
            return Ok(Vec::new());
        }
        let mut hosts: Vec<Host> =
            serde_json::from_str(text).map_err(|e| corrupt_error(&path, &e.to_string()))?;
        for h in &mut hosts {
            h.group = normalize_group(&h.group);
        }
        Ok(hosts)
    }

    fn write_locked(&self, hosts: &[Host]) -> AppResult<()> {
        let json =
            serde_json::to_string_pretty(hosts).map_err(|e| AppError::other(e.to_string()))?;
        let _ = std::fs::create_dir_all(&self.dir);
        fsutil::atomic_write(&self.path(), json.as_bytes(), None).map_err(|e| {
            AppError::new(
                ErrorKind::Io,
                format!("Could not write {}: {e}", self.path().display()),
            )
        })
    }

    /// Like `read_locked`, but an unreadable file is first copied aside and then treated as empty
    /// so that the caller can write a fresh list without destroying the only copy of the old one.
    fn read_for_update_locked(&self) -> AppResult<Vec<Host>> {
        match self.read_locked() {
            Err(e) if e.kind == ErrorKind::DataCorrupt => {
                fsutil::copy_to_unique_sibling(&self.path(), "corrupt").map_err(|io| {
                    AppError::new(
                        ErrorKind::Io,
                        format!(
                            "Could not back up the unreadable {}: {io}",
                            self.path().display()
                        ),
                    )
                })?;
                Ok(Vec::new())
            }
            other => other,
        }
    }

    pub fn load(&self) -> AppResult<Vec<Host>> {
        let _g = self.guard();
        self.read_locked()
    }

    pub fn get(&self, id: &str) -> AppResult<Option<Host>> {
        Ok(self.load()?.into_iter().find(|h| h.id == id))
    }

    /// Creates or updates a host. A new host (empty id) that has the same identity as a saved one
    /// updates that entry instead of adding a duplicate. If the address, port, user name or
    /// authentication kind of an existing host changes, its stored secret is dropped (it was
    /// meant for the old target) unless a new password is supplied together with the change.
    pub fn save(&self, mut host: Host, password: Option<String>) -> AppResult<Host> {
        host.host = host.host.trim().to_string();
        host.username = host.username.trim().to_string();
        if host.host.is_empty() {
            return Err(AppError::new(
                ErrorKind::InvalidInput,
                "The host address is required",
            ));
        }
        if host.username.is_empty() {
            return Err(AppError::new(
                ErrorKind::InvalidInput,
                "The user name is required",
            ));
        }
        if host.port == 0 {
            return Err(AppError::new(
                ErrorKind::InvalidInput,
                "The port must be between 1 and 65535",
            ));
        }
        host.group = normalize_group(&host.group);
        if host.mfa {
            host.save_password = false;
        }
        if host.auth == "interactive" {
            host.mfa = false;
            host.save_password = false;
            host.key_path = None;
            host.agent_socket = None;
        } else if host.auth == "agent" {
            host.save_password = false;
            host.key_path = None;
            host.agent_socket = host
                .agent_socket
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty());
        } else {
            host.agent_socket = None;
            host.auth = if host.uses_key() { "key" } else { "password" }.to_string();
        }

        let _g = self.guard();
        let mut all = self.read_for_update_locked()?;

        let position = if host.id.is_empty() {
            find_duplicate(&all, &host)
        } else {
            all.iter().position(|h| h.id == host.id)
        };
        let mut drop_old_secret = false;
        match position {
            Some(i) => {
                let old = &all[i];
                if host.id.is_empty() {
                    host.production |= old.production;
                }
                if host.id.is_empty() && host.name.trim().is_empty() {
                    host.name = old.name.clone();
                }
                host.id = old.id.clone();
                drop_old_secret =
                    old.identity() != host.identity() || old.save_password != host.save_password;
            }
            None if host.id.is_empty() => host.id = uuid::Uuid::new_v4().to_string(),
            // A restored profile ID might still have a credential from a
            // deleted or damaged profile. Its original target is unknown.
            None => drop_old_secret = true,
        }
        host.validate_route()?;
        if host.name.trim().is_empty() {
            host.name = host.host.clone();
        }
        match position {
            Some(i) => all[i] = host.clone(),
            None => all.push(host.clone()),
        }
        // Revoke before publishing the new target. If the profile write fails
        // afterwards, prompting again is safer than reusing a stale secret.
        if drop_old_secret {
            self.secrets.delete(&host.id)?;
        }
        self.write_locked(&all)?;
        if let Some(p) = password.filter(|p| host.save_password && !p.is_empty()) {
            self.secrets.set(&host.id, &p)?;
        }
        Ok(host)
    }

    pub fn delete(&self, id: &str) -> AppResult<()> {
        let _g = self.guard();
        let mut all = self.read_for_update_locked()?;
        let before = all.len();
        all.retain(|h| h.id != id);
        if all.len() != before {
            self.secrets.delete(id)?;
            self.write_locked(&all)?;
        }
        Ok(())
    }

    // Authentication can finish after a profile edit. Check the same identity
    // and Remember setting under the lock used by save and delete.
    fn check_credential_target(&self, host: &Host) -> AppResult<()> {
        if host.save_password
            && self.read_locked()?.iter().any(|current| {
                current.id == host.id
                    && current.save_password
                    && current.identity() == host.identity()
            })
        {
            Ok(())
        } else {
            Err("The connection profile changed. Check its credentials before reconnecting.".into())
        }
    }

    pub fn secret(&self, host: &Host) -> AppResult<Option<String>> {
        if !host.save_password {
            return Ok(None);
        }
        let _guard = self.guard();
        self.check_credential_target(host)?;
        Ok(self.secrets.get(&host.id))
    }

    pub fn remember_secret(&self, host: &Host, secret: &str) -> AppResult<()> {
        let _guard = self.guard();
        self.check_credential_target(host)?;
        self.secrets.set(&host.id, secret)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[derive(Default)]
    struct MemSecrets(
        Mutex<HashMap<String, String>>,
        std::sync::atomic::AtomicBool,
    );

    impl SecretStore for MemSecrets {
        fn get(&self, id: &str) -> Option<String> {
            self.0.lock().unwrap().get(id).cloned()
        }
        fn set(&self, id: &str, secret: &str) -> AppResult<()> {
            self.0.lock().unwrap().insert(id.into(), secret.into());
            Ok(())
        }
        fn delete(&self, id: &str) -> AppResult<()> {
            if self.1.load(std::sync::atomic::Ordering::Relaxed) {
                return Err("Keychain unavailable".into());
            }
            self.0.lock().unwrap().remove(id);
            Ok(())
        }
    }

    fn store() -> (tempfile::TempDir, HostStore, Arc<MemSecrets>) {
        let dir = tempfile::tempdir().unwrap();
        let secrets = Arc::new(MemSecrets::default());
        let s = HostStore::new(dir.path().to_path_buf(), secrets.clone());
        (dir, s, secrets)
    }

    fn host(addr: &str, user: &str) -> Host {
        Host {
            id: String::new(),
            name: String::new(),
            group: String::new(),
            host: addr.into(),
            port: 22,
            username: user.into(),
            auth: "password".into(),
            agent_socket: None,
            key_path: None,
            save_password: true,
            jump_ids: vec![],
            auto_reconnect: false,
            mfa: false,
            production: false,
            tmux: None,
        }
    }

    fn key_host(addr: &str, user: &str, key: &str) -> Host {
        Host {
            auth: "key".into(),
            key_path: Some(key.into()),
            ..host(addr, user)
        }
    }

    #[test]
    fn routed_hosts_are_distinct_and_changes_invalidate_secrets() {
        let (_dir, store, secrets) = store();
        let gateway = store.save(host("gateway", "alex"), None).unwrap();
        let direct = store
            .save(host("private", "alex"), Some("direct".into()))
            .unwrap();
        let mut routed = host("private", "alex");
        routed.auto_reconnect = true;
        routed.tmux = Some("dev".into());
        routed.jump_ids = vec![gateway.id.clone()];
        let mut saved = store.save(routed, Some("via".into())).unwrap();
        assert_ne!(direct.id, saved.id);
        assert_eq!(store.get(&saved.id).unwrap().unwrap(), saved);
        saved.jump_ids.push(gateway.id);
        assert!(saved.validate_route().is_err());
        saved.jump_ids = vec![saved.id.clone()];
        assert!(saved.validate_route().is_err());
        saved.jump_ids = vec!["second".into()];
        store.save(saved.clone(), None).unwrap();
        assert_eq!(secrets.get(&saved.id), None);
        assert_eq!(secrets.get(&direct.id).as_deref(), Some("direct"));
    }

    #[test]
    fn missing_file_is_an_empty_list() {
        let (_d, s, _) = store();
        assert!(s.load().unwrap().is_empty());
    }

    #[test]
    fn save_and_load_round_trip_with_defaults() {
        let (_d, s, _) = store();
        let saved = s.save(host("10.0.0.1", "root"), None).unwrap();
        assert!(!saved.id.is_empty());
        assert_eq!(saved.name, "10.0.0.1");
        assert_eq!(saved.group, DEFAULT_GROUP);
        assert_eq!(s.load().unwrap(), vec![saved]);
    }

    #[test]
    fn legacy_default_group_is_normalised_on_load_without_touching_the_file() {
        let (d, s, _) = store();
        let legacy = format!(
            r#"[{{"id":"a","name":"n","group":"{LEGACY_DEFAULT_GROUP}","host":"h","port":22,"username":"u","auth":"password","key_path":null,"save_password":true}}]"#
        );
        std::fs::write(d.path().join(FILE_NAME), &legacy).unwrap();
        assert_eq!(s.load().unwrap()[0].group, DEFAULT_GROUP);
        assert_eq!(
            std::fs::read_to_string(d.path().join(FILE_NAME)).unwrap(),
            legacy
        );
        // The next save persists the migrated name.
        s.save(host("other", "u"), None).unwrap();
        let text = std::fs::read_to_string(d.path().join(FILE_NAME)).unwrap();
        assert!(!text.contains(LEGACY_DEFAULT_GROUP));
    }

    #[test]
    fn loading_has_no_side_effects_even_with_duplicates() {
        let (d, s, secrets) = store();
        let dup = r#"[
            {"id":"a","name":"a","group":"g","host":"h","port":22,"username":"u","auth":"password","key_path":null,"save_password":true},
            {"id":"b","name":"b","group":"g","host":"h","port":22,"username":"u","auth":"password","key_path":null,"save_password":true}
        ]"#;
        std::fs::write(d.path().join(FILE_NAME), dup).unwrap();
        secrets.set("a", "pw-a").unwrap();
        secrets.set("b", "pw-b").unwrap();
        assert_eq!(s.load().unwrap().len(), 2);
        assert_eq!(s.load().unwrap().len(), 2);
        assert_eq!(
            std::fs::read_to_string(d.path().join(FILE_NAME)).unwrap(),
            dup
        );
        assert_eq!(secrets.get("a").as_deref(), Some("pw-a"));
        assert_eq!(secrets.get("b").as_deref(), Some("pw-b"));
    }

    #[test]
    fn missing_optional_fields_and_bom_are_tolerated() {
        let (d, s, _) = store();
        std::fs::write(
            d.path().join(FILE_NAME),
            "\u{feff}[{\"id\":\"a\",\"host\":\"h\",\"username\":\"u\"}]",
        )
        .unwrap();
        let h = &s.load().unwrap()[0];
        assert_eq!(
            (h.port, h.auth.as_str(), h.group.as_str()),
            (22, "password", DEFAULT_GROUP)
        );
    }

    #[test]
    fn corrupt_file_is_reported_not_treated_as_empty_and_survives_a_later_save() {
        let (d, s, _) = store();
        let path = d.path().join(FILE_NAME);
        std::fs::write(&path, "[{ broken").unwrap();
        let err = s.load().unwrap_err();
        assert_eq!(err.kind, ErrorKind::DataCorrupt);
        assert!(err.message.contains("hosts.json"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[{ broken");

        s.save(host("h", "u"), None).unwrap();
        assert_eq!(s.load().unwrap().len(), 1);
        let backups: Vec<_> = std::fs::read_dir(d.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("hosts.json.corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            std::fs::read_to_string(d.path().join(&backups[0])).unwrap(),
            "[{ broken"
        );
    }

    #[test]
    fn writes_are_atomic_and_leave_no_temp_files() {
        let (d, s, _) = store();
        s.save(host("a", "u"), None).unwrap();
        s.save(host("b", "u"), None).unwrap();
        let names: Vec<_> = std::fs::read_dir(d.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec![FILE_NAME.to_string()]);
    }

    #[test]
    fn new_host_with_same_identity_updates_the_existing_entry() {
        let (_d, s, _) = store();
        let first = s
            .save(
                Host {
                    name: "web".into(),
                    ..host("Example.com", "root")
                },
                None,
            )
            .unwrap();
        let again = s
            .save(
                Host {
                    group: "Prod".into(),
                    ..host("example.com", "root")
                },
                None,
            )
            .unwrap();
        assert_eq!(again.id, first.id);
        assert_eq!(
            again.name, "web",
            "a blank name must not erase the existing one"
        );
        assert_eq!(again.group, "Prod");
        assert_eq!(s.load().unwrap().len(), 1);
    }

    #[test]
    fn production_survives_duplicate_saves_until_explicitly_edited() {
        let (_d, s, _) = store();
        let mut first = host("10.0.0.5", "deploy");
        first.production = true;
        s.save(first, None).unwrap();
        let mut saved = s.save(host("10.0.0.5", "deploy"), None).unwrap();
        assert!(saved.production);
        saved.production = false;
        s.save(saved, None).unwrap();
        assert!(!s.load().unwrap()[0].production);
    }

    #[test]
    fn distinct_keys_users_ports_and_auth_kinds_are_distinct_hosts() {
        let (_d, s, _) = store();
        s.save(key_host("10.0.0.5", "deploy", "/k/a"), None)
            .unwrap();
        s.save(key_host("10.0.0.5", "deploy", "/k/b"), None)
            .unwrap();
        s.save(host("10.0.0.5", "deploy"), None).unwrap();
        s.save(host("10.0.0.5", "root"), None).unwrap();
        s.save(
            Host {
                port: 2222,
                ..host("10.0.0.5", "deploy")
            },
            None,
        )
        .unwrap();
        assert_eq!(s.load().unwrap().len(), 5);
        // The same key path again is a duplicate.
        s.save(key_host("10.0.0.5", "deploy", "/k/a"), None)
            .unwrap();
        assert_eq!(s.load().unwrap().len(), 5);
    }

    #[test]
    fn interactive_and_mfa_profiles_do_not_retain_credentials() {
        let (_dir, store, secrets) = store();
        for method in ["interactive", "password", "key", "agent"] {
            let saved = store
                .save(host(method, "user"), Some("old".into()))
                .unwrap();
            let updated = store
                .save(
                    Host {
                        auth: method.into(),
                        mfa: true,
                        ..saved
                    },
                    Some("temporary".into()),
                )
                .unwrap();
            assert!(!updated.save_password);
            assert_eq!(secrets.get(&updated.id), None);
            assert!(store.remember_secret(&updated, "new").is_err());
            assert_eq!(store.get(&updated.id).unwrap().unwrap(), updated);
        }
    }

    #[test]
    fn switching_to_agent_revokes_secrets_and_keeps_sockets_distinct() {
        let (_d, s, secrets) = store();
        let saved = s
            .save(host("example.org", "dev"), Some("pw".into()))
            .unwrap();
        let agent = s
            .save(
                Host {
                    auth: "agent".into(),
                    agent_socket: Some("  /tmp/first.sock  ".into()),
                    key_path: Some("/old/path".into()),
                    ..saved
                },
                None,
            )
            .unwrap();
        assert_eq!(secrets.get(&agent.id), None);
        assert!(!agent.save_password);
        assert_eq!(agent.key_path, None);
        assert_eq!(agent.agent_socket.as_deref(), Some("/tmp/first.sock"));
        let other = s
            .save(
                Host {
                    id: String::new(),
                    agent_socket: Some("/tmp/second.sock".into()),
                    ..agent.clone()
                },
                None,
            )
            .unwrap();
        assert_ne!(other.id, agent.id);
        assert_eq!(s.load().unwrap().len(), 2);
    }

    #[test]
    fn changing_the_target_drops_the_stored_secret() {
        let (_d, s, secrets) = store();
        let saved = s
            .save(host("old.example.com", "root"), Some("pw".into()))
            .unwrap();
        assert_eq!(secrets.get(&saved.id).as_deref(), Some("pw"));

        // Renaming keeps it.
        s.save(
            Host {
                name: "renamed".into(),
                ..saved.clone()
            },
            None,
        )
        .unwrap();
        assert_eq!(secrets.get(&saved.id).as_deref(), Some("pw"));

        for changed in [
            Host {
                host: "new.example.com".into(),
                ..saved.clone()
            },
            Host {
                port: 2200,
                ..saved.clone()
            },
            Host {
                username: "other".into(),
                ..saved.clone()
            },
            Host {
                auth: "key".into(),
                key_path: Some("/k".into()),
                ..saved.clone()
            },
        ] {
            secrets.set(&saved.id, "pw").unwrap();
            s.save(changed, None).unwrap();
            assert_eq!(secrets.get(&saved.id), None);
            s.save(saved.clone(), None).unwrap();
        }
    }

    #[test]
    fn a_new_password_supplied_with_a_target_change_is_kept() {
        let (_d, s, secrets) = store();
        let saved = s.save(host("old", "root"), Some("old-pw".into())).unwrap();
        s.save(
            Host {
                host: "new".into(),
                ..saved.clone()
            },
            Some("new-pw".into()),
        )
        .unwrap();
        assert_eq!(secrets.get(&saved.id).as_deref(), Some("new-pw"));
    }

    #[test]
    fn disabling_save_password_and_deleting_remove_the_secret() {
        let (_d, s, secrets) = store();
        let saved = s.save(host("h", "u"), Some("pw".into())).unwrap();
        s.save(
            Host {
                save_password: false,
                ..saved.clone()
            },
            None,
        )
        .unwrap();
        assert_eq!(secrets.get(&saved.id), None);

        secrets.set(&saved.id, "pw").unwrap();
        s.delete(&saved.id).unwrap();
        assert_eq!(secrets.get(&saved.id), None);
        assert!(s.load().unwrap().is_empty());
    }

    #[test]
    fn failed_revocation_keeps_the_original_profile_and_blocks_stale_secrets() {
        let (_d, s, secrets) = store();
        let old = s
            .save(key_host("old", "alex", "/key-a"), Some("first".into()))
            .unwrap();
        let mut changed = old.clone();
        changed.key_path = Some("/key-b".into());
        secrets.1.store(true, std::sync::atomic::Ordering::Relaxed);
        assert!(s.save(changed.clone(), None).is_err());
        assert!(s
            .save(
                Host {
                    host: "other".into(),
                    ..old.clone()
                },
                None
            )
            .is_err());
        assert!(s
            .save(
                Host {
                    save_password: false,
                    ..old.clone()
                },
                None
            )
            .is_err());
        assert!(s.delete(&old.id).is_err());
        assert_eq!(s.get(&old.id).unwrap().as_ref(), Some(&old));
        assert!(s.secret(&changed).is_err());
        secrets.1.store(false, std::sync::atomic::Ordering::Relaxed);
        let current = s.save(changed, None).unwrap();
        assert!(s.remember_secret(&old, "late").is_err());
        assert_eq!(s.secret(&current).unwrap(), None);
        let disabled = s
            .save(
                Host {
                    save_password: false,
                    ..current.clone()
                },
                None,
            )
            .unwrap();
        secrets.set(&disabled.id, "stale").unwrap();
        assert_eq!(s.secret(&disabled).unwrap(), None);
        assert!(s.remember_secret(&current, "late").is_err());
        s.save(current.clone(), None).unwrap();
        assert_eq!(s.secret(&current).unwrap(), None);
    }

    #[test]
    fn a_restored_id_cannot_inherit_an_orphaned_credential() {
        let (_d, s, secrets) = store();
        let mut restored = host("restored", "alex");
        restored.id = "old-id".into();
        secrets.set(&restored.id, "orphaned").unwrap();
        let saved = s.save(restored, None).unwrap();
        assert_eq!(s.secret(&saved).unwrap(), None);
    }

    #[test]
    fn invalid_hosts_are_rejected() {
        let (_d, s, _) = store();
        assert_eq!(
            s.save(host(" ", "u"), None).unwrap_err().kind,
            ErrorKind::InvalidInput
        );
        assert_eq!(
            s.save(host("h", " "), None).unwrap_err().kind,
            ErrorKind::InvalidInput
        );
        assert_eq!(
            s.save(
                Host {
                    port: 0,
                    ..host("h", "u")
                },
                None
            )
            .unwrap_err()
            .kind,
            ErrorKind::InvalidInput
        );
    }

    #[test]
    fn concurrent_saves_are_serialised() {
        let (_d, s, _) = store();
        let s = Arc::new(s);
        let handles: Vec<_> = (0..24)
            .map(|i| {
                let s = s.clone();
                std::thread::spawn(move || {
                    s.save(host(&format!("host{i}"), "u"), None).unwrap();
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(s.load().unwrap().len(), 24);
    }
}
