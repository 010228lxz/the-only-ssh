//! Explicit, file-based synchronization. The schema has no field for credentials,
//! key paths, host keys, commands, connection routes or automatic actions.
use crate::{error::AppResult, fsutil};
use serde::{Deserialize, Serialize};
use std::{fs, io::Read, path::Path};
const NAME: &str = "the-only-ssh.sync.json";
const MAX: u64 = 1024 * 1024;
#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    name: String,
    group: String,
    host: String,
    port: u16,
    username: String,
}
#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    version: u8,
    theme: String,
    sidebar_width: u16,
    edit_default: bool,
    hosts: Vec<Profile>,
}
impl Snapshot {
    fn validate(&self) -> AppResult<()> {
        if self.version != 1
            || !matches!(
                self.theme.as_str(),
                "system" | "light" | "dark" | "black" | "glass"
            )
            || !(200..=440).contains(&self.sidebar_width)
            || self.hosts.len() > 2000
        {
            return Err("Unsupported sync file or invalid preferences".into());
        }
        for h in &self.hosts {
            if h.port == 0
                || h.host.trim().is_empty()
                || h.username.trim().is_empty()
                || [&h.name, &h.host, &h.username, &h.group]
                    .iter()
                    .any(|v| v.len() > 512 || v.chars().any(char::is_control))
            {
                return Err("Invalid host metadata in sync file".into());
            }
        }
        Ok(())
    }
}
fn read(path: &Path) -> AppResult<Option<Snapshot>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
        Ok(meta) if !meta.is_file() || meta.len() > MAX => {
            return Err("Choose a regular sync file under 1 MiB".into())
        }
        _ => (),
    }
    let mut bytes = vec![];
    fs::File::open(path)?
        .take(MAX + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX {
        return Err("Sync file is too large".into());
    }
    let snapshot: Snapshot = serde_json::from_slice(&bytes)
        .map_err(|_| "Cannot read sync file. Check the format and version.")?;
    snapshot.validate()?;
    Ok(Some(snapshot))
}
fn exchange(
    folder: &Path,
    save: Option<Snapshot>,
    expected: Option<Snapshot>,
) -> AppResult<Option<Snapshot>> {
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("Choose an existing sync folder".into());
    }
    let path = folder.join(NAME);
    let current = read(&path)?;
    if let Some(snapshot) = save {
        snapshot.validate()?;
        if current != expected {
            return Err(
                "The sync file changed on another device. Refresh before publishing.".into(),
            );
        }
        let data = serde_json::to_vec_pretty(&snapshot).map_err(|e| e.to_string())?;
        if data.len() as u64 > MAX {
            return Err("Sync file is too large".into());
        }
        fsutil::atomic_write(&path, &data, None)?;
        return Ok(Some(snapshot));
    }
    Ok(current)
}
#[tauri::command]
pub async fn sync_file(
    folder: String,
    save: Option<Snapshot>,
    expected: Option<Snapshot>,
) -> AppResult<Option<Snapshot>> {
    tauri::async_runtime::spawn_blocking(move || exchange(Path::new(&folder), save, expected))
        .await
        .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sync_accepts_only_supported_app_themes() {
        let mut snapshot = Snapshot {
            version: 1,
            theme: String::new(),
            sidebar_width: 272,
            edit_default: false,
            hosts: vec![],
        };
        for theme in ["system", "light", "dark", "black", "glass"] {
            snapshot.theme = theme.into();
            snapshot.validate().unwrap();
        }
        snapshot.theme = "unknown".into();
        assert!(snapshot.validate().is_err());
    }

    #[test]
    fn sync_refuses_secret_fields_and_stale_overwrites() {
        let tmp = tempfile::tempdir().unwrap();
        let snapshot = || Snapshot {
            version: 1,
            theme: "system".into(),
            sidebar_width: 244,
            edit_default: false,
            hosts: vec![],
        };
        exchange(tmp.path(), Some(snapshot()), None).unwrap();
        assert_eq!(exchange(tmp.path(), None, None).unwrap(), Some(snapshot()));
        assert!(exchange(tmp.path(), Some(snapshot()), None).is_err());
        let mut raw = serde_json::to_value(snapshot()).unwrap();
        raw["hosts"] = serde_json::json!([{"name":"a","host":"x","group":"g","port":22,"username":"alex","key_path":"secret"}]);
        fs::write(tmp.path().join(NAME), raw.to_string()).unwrap();
        assert!(exchange(tmp.path(), None, None).is_err());
    }
}
