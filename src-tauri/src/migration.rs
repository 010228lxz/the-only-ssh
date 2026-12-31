//! First-run storage setup. Publish an entire validated snapshot in one rename.
//! Never use the old credential service, even when importing saved profiles.
use crate::{
    error::{AppError, AppResult},
    fsutil::atomic_write,
    hosts, keys, knownhosts,
};
use std::{fs, path::Path, sync::Arc};

#[derive(serde::Serialize)]
pub struct Preview {
    hosts: usize,
    fingerprints: usize,
    keys: usize,
}

fn present(path: &Path, directory: bool) -> AppResult<bool> {
    match fs::symlink_metadata(path) {
        Ok(m) if (directory && m.is_dir()) || (!directory && m.is_file()) => Ok(true),
        Ok(_) => Err(format!("Unexpected file type at {}", path.display()).into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

fn prepare(dest: &Path, copy: Option<bool>) -> AppResult<Option<Preview>> {
    if present(dest, true)? {
        return Ok(None);
    }
    let base = dest.parent().ok_or("Missing application directory")?;
    let old = base.join("LinuxSSH");
    let mut profiles = Vec::new();
    let mut trust = None;
    let mut key_names = Vec::new();
    if copy != Some(false) && present(&old, true)? {
        if present(&old.join("hosts.json"), false)? {
            profiles = hosts::HostStore::new(old.clone(), Arc::new(hosts::OsKeychain)).load()?;
        }
        if present(&old.join("known_hosts.json"), false)? {
            trust = Some(fs::read_to_string(old.join("known_hosts.json"))?);
        }
        if present(&old.join("keys"), true)? {
            for item in fs::read_dir(old.join("keys"))? {
                let name = item?.file_name();
                if let Some(id) = name
                    .to_str()
                    .and_then(|n| n.strip_prefix("id_"))
                    .filter(|n| !n.contains('.'))
                {
                    key_names.push(id.to_owned());
                }
            }
        }
    }
    let fingerprints = trust
        .as_deref()
        .map(knownhosts::parse)
        .transpose()
        .map_err(|e| AppError::other(format!("Cannot import trusted hosts: {e}")))?
        .map_or(0, |m| m.len());
    if copy.is_none() && (!profiles.is_empty() || fingerprints > 0 || !key_names.is_empty()) {
        return Ok(Some(Preview {
            hosts: profiles.len(),
            fingerprints,
            keys: key_names.len(),
        }));
    }
    fs::create_dir_all(base)?;
    let stage = tempfile::Builder::new()
        .prefix(".onlyssh-")
        .tempdir_in(base)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(stage.path(), fs::Permissions::from_mode(0o700))?;
    }
    if !key_names.is_empty() {
        let dir = stage.path().join("keys");
        keys::run(&dir, keys::KeyAction::List)?;
        for name in key_names {
            keys::copy_pair(&old.join("keys"), &dir, &name)?;
        }
    }
    for h in &mut profiles {
        h.save_password = false;
        if let Some(path) = &h.key_path {
            if let Ok(relative) = Path::new(path).strip_prefix(old.join("keys")) {
                if relative.components().count() != 1
                    || !stage.path().join("keys").join(relative).is_file()
                {
                    return Err(format!("Missing managed key for {}", h.name).into());
                }
                h.key_path = Some(
                    dest.join("keys")
                        .join(relative)
                        .to_string_lossy()
                        .into_owned(),
                );
            }
        }
    }
    if let Some(data) = trust {
        atomic_write(
            &stage.path().join("known_hosts.json"),
            data.as_bytes(),
            Some(0o600),
        )?;
    }
    // Even a fresh start publishes a nonempty directory. A concurrent launch
    // cannot replace it with a different decision.
    atomic_write(
        &stage.path().join("hosts.json"),
        &serde_json::to_vec_pretty(&profiles).map_err(|e| AppError::other(e.to_string()))?,
        Some(0o600),
    )?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        use rustix::fs::{renameat_with, RenameFlags, CWD};
        renameat_with(CWD, stage.path(), CWD, dest, RenameFlags::NOREPLACE)
            .map_err(std::io::Error::from)?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    fs::rename(stage.path(), dest)?;
    Ok(None)
}

#[tauri::command]
pub async fn prepare_storage(
    window: tauri::Window,
    copy: Option<bool>,
) -> AppResult<Option<Preview>> {
    if window.label() != "main" {
        return Err("Use the main window for setup".into());
    }
    tauri::async_runtime::spawn_blocking(move || prepare(&hosts::config_dir(), copy))
        .await
        .map_err(|_| "Storage setup interrupted")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn import_preserves_ids_trust_and_encrypted_keys_without_sharing_secrets() {
        let base = tempfile::tempdir().unwrap();
        let old = base.path().join("LinuxSSH");
        let dest = base.path().join("The Only SSH");
        fs::create_dir(&old).unwrap();
        let keys_dir = old.join("keys");
        keys::run(
            &keys_dir,
            keys::KeyAction::Create {
                name: "demo".into(),
                algorithm: "ed25519".into(),
                comment: String::new(),
                import: None,
                passphrase: "test-only".into(),
            },
        )
        .unwrap();
        let input=json!([
          {"id":"a","username":"u","host":"jump","save_password":true},
          {"id":"b","username":"u","host":"app","auth":"key","key_path":keys_dir.join("id_demo"),"jump_ids":["a"]},
          {"id":"c","username":"u","host":"external","auth":"key","key_path":"~/.ssh/id_external"}
        ]).to_string();
        let trust = json!({"app:22":"ab".repeat(32)}).to_string();
        fs::write(old.join("hosts.json"), &input).unwrap();
        fs::write(old.join("known_hosts.json"), &trust).unwrap();
        let preview = prepare(&dest, None).unwrap().unwrap();
        assert_eq!(
            (preview.hosts, preview.keys, preview.fingerprints),
            (3, 1, 1)
        );
        assert!(!dest.exists());
        prepare(&dest, Some(true)).unwrap();
        let profiles = hosts::HostStore::new(dest.clone(), Arc::new(hosts::OsKeychain))
            .load()
            .unwrap();
        assert!(!profiles[0].save_password);
        assert_eq!(profiles[1].jump_ids, [profiles[0].id.clone()]);
        assert_eq!(
            profiles[1].key_path.as_deref(),
            dest.join("keys").join("id_demo").to_str()
        );
        assert_eq!(profiles[2].key_path.as_deref(), Some("~/.ssh/id_external"));
        assert_eq!(
            fs::read_to_string(dest.join("known_hosts.json")).unwrap(),
            trust
        );
        fs::remove_file(dest.join("keys").join("id_demo")).unwrap();
        assert!(keys_dir.join("id_demo").is_file());
        fs::write(dest.join("hosts.json"), "[]").unwrap();
        prepare(&dest, Some(true)).unwrap();
        assert_eq!(fs::read_to_string(dest.join("hosts.json")).unwrap(), "[]");
        assert_eq!(fs::read_to_string(old.join("hosts.json")).unwrap(), input);
        assert_eq!(
            fs::read_to_string(old.join("known_hosts.json")).unwrap(),
            trust
        );
    }

    #[test]
    fn damaged_source_and_partial_keys_never_publish_partial_data() {
        let base = tempfile::tempdir().unwrap();
        let old = base.path().join("LinuxSSH");
        let dest = base.path().join("The Only SSH");
        fs::create_dir_all(old.join("keys")).unwrap();
        fs::write(old.join("hosts.json"), "broken").unwrap();
        assert!(prepare(&dest, None).is_err());
        fs::write(old.join("hosts.json"), "[]").unwrap();
        fs::write(old.join("keys/id_bad"), "broken").unwrap();
        assert!(prepare(&dest, Some(true)).is_err());
        assert!(!dest.exists());
        prepare(&dest, Some(false)).unwrap();
        assert_eq!(fs::read_to_string(dest.join("hosts.json")).unwrap(), "[]");
        assert!(prepare(&dest, None).unwrap().is_none());
        assert!(old.join("keys/id_bad").is_file());
    }

    #[test]
    fn clean_install_creates_only_the_new_directory() {
        let base = tempfile::tempdir().unwrap();
        let dest = base.path().join("The Only SSH");
        assert!(prepare(&dest, None).unwrap().is_none());
        assert!(!base.path().join("LinuxSSH").exists());
        assert!(dest.join("hosts.json").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_linked_data() {
        let base = tempfile::tempdir().unwrap();
        let dest = base.path().join("The Only SSH");
        let old = base.path().join("LinuxSSH");
        fs::create_dir(&old).unwrap();
        std::os::unix::fs::symlink("elsewhere", old.join("hosts.json")).unwrap();
        assert!(prepare(&dest, Some(true)).is_err());
        assert!(!dest.exists());
    }
}
