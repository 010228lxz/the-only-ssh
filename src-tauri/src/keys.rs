//! Managed OpenSSH keys. Neither private bytes nor decrypted material leave Rust.
use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use ssh_key::{
    getrandom::SysRng, rand_core::UnwrapErr, Algorithm, HashAlg, LineEnding, PrivateKey, PublicKey,
};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum KeyAction {
    List,
    Create {
        name: String,
        algorithm: String,
        comment: String,
        import: Option<PathBuf>,
        passphrase: String,
    },
}
#[derive(Serialize)]
pub struct KeyInfo {
    name: String,
    path: PathBuf,
    public: String,
    fingerprint: String,
}

fn path_in(dir: &Path, name: &str) -> AppResult<PathBuf> {
    if name.is_empty()
        || name.len() > 64
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return Err("Use 1–64 letters, digits, underscores or hyphens for the key name".into());
    }
    Ok(dir.join(format!("id_{name}")))
}

fn read_private(path: &Path) -> AppResult<PrivateKey> {
    if !fs::symlink_metadata(path)?.is_file() {
        return Err("Choose a regular OpenSSH private key file".into());
    }
    let mut bytes = Zeroizing::new(Vec::new());
    fs::File::open(path)?.take(65537).read_to_end(&mut bytes)?;
    if bytes.len() > 65536 {
        return Err("Key exceeds 64 KiB".into());
    }
    PrivateKey::from_openssh(&*bytes).map_err(|_| "Expected an OpenSSH private key".into())
}

fn describe(dir: &Path, name: &str) -> AppResult<KeyInfo> {
    let path = path_in(dir, name)?;
    let private = read_private(&path)?;
    let pub_path = path.with_extension("pub");
    let meta = fs::symlink_metadata(&pub_path)?;
    if !meta.is_file() || meta.len() > 65536 {
        return Err("Invalid managed public key file".into());
    }
    let public = PublicKey::read_openssh_file(&pub_path).map_err(|_| "Cannot read public key")?;
    if !private.is_encrypted() || public.key_data() != private.public_key().key_data() {
        return Err("Managed key pair does not match".into());
    }
    Ok(KeyInfo {
        name: name.to_string(),
        path,
        public: public.to_openssh().map_err(|_| "Invalid public key")?,
        fingerprint: public.fingerprint(HashAlg::Sha256).to_string(),
    })
}

pub(crate) fn copy_pair(source: &Path, dest: &Path, name: &str) -> AppResult<()> {
    let original = describe(source, name)?;
    let path = path_in(dest, name)?;
    for (from, to) in [
        (&original.path, &path),
        (
            &original.path.with_extension("pub"),
            &path.with_extension("pub"),
        ),
    ] {
        crate::fsutil::atomic_write(to, &fs::read(from)?, Some(0o600))?;
    }
    if describe(dest, name)?.fingerprint != original.fingerprint {
        return Err("Managed key changed during import".into());
    }
    Ok(())
}

pub fn install_key(name: &str, fingerprint: &str) -> AppResult<String> {
    let key = describe(&crate::hosts::config_dir().join("keys"), name)?;
    if key.fingerprint != fingerprint {
        return Err("Public key changed. Review the key again.".into());
    }
    // Ignore comments on disk. Install exactly one canonical public key.
    Ok(key
        .public
        .split_whitespace()
        .take(2)
        .collect::<Vec<_>>()
        .join(" "))
}

pub(crate) fn run(dir: &Path, action: KeyAction) -> AppResult<Vec<KeyInfo>> {
    let builder = fs::DirBuilder::new();
    #[cfg(unix)]
    let builder = {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = builder;
        builder.mode(0o700);
        builder
    };
    if let Err(e) = builder.create(dir) {
        if !fs::symlink_metadata(dir)?.is_dir() {
            return Err(e.into());
        }
    }
    if let KeyAction::Create {
        name,
        algorithm,
        comment,
        import,
        passphrase,
    } = action
    {
        let password = Zeroizing::new(passphrase);
        let path = path_in(dir, &name)?;
        if password.is_empty() {
            return Err("Enter a passphrase to protect the managed key".into());
        }
        if comment.len() > 200 || comment.chars().any(char::is_control) {
            return Err("Use a single-line comment up to 200 bytes".into());
        }
        if path.exists() || path.with_extension("pub").exists() {
            return Err("Choose an unused key name".into());
        }
        let mut key = if let Some(input) = import {
            let input = read_private(&input)?;
            if input.is_encrypted() {
                input
                    .decrypt(password.as_bytes())
                    .map_err(|_| "Cannot unlock the selected key")?
            } else {
                input
            }
        } else {
            let alg = match algorithm.as_str() {
                "ed25519" => Algorithm::Ed25519,
                "rsa" => Algorithm::Rsa { hash: None },
                _ => return Err("Unsupported key type".into()),
            };
            PrivateKey::random(&mut UnwrapErr(SysRng), alg)
                .map_err(|_| "Could not generate an SSH key")?
        };
        if !matches!(key.algorithm(), Algorithm::Ed25519 | Algorithm::Rsa { .. }) {
            return Err("Choose an Ed25519 or RSA key".into());
        }
        key.set_comment(comment);
        let public = key
            .public_key()
            .to_openssh()
            .map_err(|_| "Cannot encode public key")?;
        let private = key
            .encrypt(&mut SysRng, password.as_bytes())
            .and_then(|k| k.to_openssh(LineEnding::LF))
            .map_err(|_| "Cannot encrypt private key")?;
        let mut secret = tempfile::NamedTempFile::new_in(dir)?;
        secret.write_all(private.as_bytes())?;
        secret.as_file().sync_all()?;
        let mut companion = tempfile::NamedTempFile::new_in(dir)?;
        writeln!(companion, "{public}")?;
        secret.persist_noclobber(&path).map_err(|e| e.error)?;
        if let Err(e) = companion.persist_noclobber(path.with_extension("pub")) {
            let _ = fs::remove_file(path);
            return Err(e.error.into());
        }
    }
    let mut keys = vec![];
    for entry in fs::read_dir(dir)? {
        let name = entry?.file_name();
        if let Some(id) = name
            .to_str()
            .and_then(|s| s.strip_prefix("id_"))
            .filter(|n| !n.contains('.'))
        {
            keys.push(describe(dir, id)?);
        }
    }
    keys.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(keys)
}

#[tauri::command]
pub async fn managed_keys(window: tauri::Window, action: KeyAction) -> AppResult<Vec<KeyInfo>> {
    if window.label() != "main" {
        return Err("Use the main window for SSH keys".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        run(&crate::hosts::config_dir().join("keys"), action)
    })
    .await
    .map_err(|_| "Key operation interrupted")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rsa_generation_and_encrypted_import() {
        let tmp = tempfile::tempdir().unwrap();
        let create = |name: &str, import| KeyAction::Create {
            name: name.into(),
            algorithm: "rsa".into(),
            comment: "test".into(),
            import,
            passphrase: "test passphrase".into(),
        };
        let first = run(tmp.path(), create("a", None)).unwrap();
        assert!(first[0].public.starts_with("ssh-rsa "));
        let both = run(tmp.path(), create("b", Some(first[0].path.clone()))).unwrap();
        assert_eq!(both[0].fingerprint, both[1].fingerprint);
    }

    #[test]
    fn encrypted_roundtrip_and_no_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let create = |name: &str, import| KeyAction::Create {
            name: name.into(),
            algorithm: "ed25519".into(),
            comment: "local test".into(),
            import,
            passphrase: "temporary test password".into(),
        };
        let keys = run(tmp.path(), create("first", None)).unwrap();
        assert!(keys[0].public.starts_with("ssh-ed25519 "));
        assert!(keys[0].fingerprint.starts_with("SHA256:"));
        assert!(read_private(&keys[0].path).unwrap().is_encrypted());
        assert!(run(tmp.path(), create("first", None)).is_err());
        assert!(run(tmp.path(), create("../escape", None)).is_err());
        let imported = run(tmp.path(), create("second", Some(keys[0].path.clone()))).unwrap();
        assert_eq!(imported[0].fingerprint, imported[1].fingerprint);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&keys[0].path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }
}
