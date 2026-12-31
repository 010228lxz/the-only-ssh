//! Local browser and bounded verification shared by both sides of a move.
use crate::error::AppResult;
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LocalAction {
    Stat {
        path: PathBuf,
    },
    Read {
        path: PathBuf,
    },
    Save {
        path: PathBuf,
        revision: String,
        content: String,
    },
    Rename {
        path: PathBuf,
        name: String,
    },
    Chmod {
        path: PathBuf,
        mode: u32,
        expected: u32,
    },
    Mkdir {
        path: PathBuf,
    },
    List {
        path: String,
    },
    Check {
        path: String,
        offset: u64,
        size: u64,
        mtime: u64,
    },
    RemoveMoved {
        path: String,
        directory: bool,
        size: u64,
        mtime: u64,
    },
}

fn modified(meta: &fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|t| t.as_secs())
}

fn mode(meta: &fs::Metadata) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Some(meta.permissions().mode())
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}
fn metadata(path: &Path) -> AppResult<fs::Metadata> {
    let meta = fs::symlink_metadata(path)?;
    if !path.is_absolute()
        || path.file_name().is_none()
        || (!meta.is_file() && !meta.is_dir())
        || path.canonicalize()? != path
    {
        return Err("Expected a regular file or folder without symbolic links".into());
    }
    Ok(meta)
}
fn text(path: &Path) -> AppResult<Value> {
    let meta = metadata(path)?;
    if !meta.is_file() || meta.len() > 1048576 {
        return Err("Select a file up to 1 MiB".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(1048577)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 != meta.len() {
        return Err("File changed while reading".into());
    }
    if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
        return Ok(json!({"binary":true}));
    }
    let revision = format!(
        "{:?}:{:?}:{}",
        mode(&meta),
        meta.modified().ok(),
        base64::engine::general_purpose::STANDARD.encode(Sha256::digest(&bytes))
    );
    Ok(json!({"content":String::from_utf8_lossy(&bytes),"revision":revision}))
}
pub(crate) fn rename(path: &Path, name: &str) -> AppResult<Value> {
    metadata(path)?;
    crate::ssh::check_local_component(name)?;
    let to = path.with_file_name(name);
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        use rustix::fs::{renameat_with, RenameFlags, CWD};
        renameat_with(CWD, path, CWD, &to, RenameFlags::NOREPLACE).map_err(std::io::Error::from)?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        if to.try_exists()? {
            return Err("Destination already exists".into());
        }
        fs::rename(path, &to)?;
    }
    Ok(Value::Null)
}

fn list(path: &str) -> AppResult<Value> {
    let dir = if path.is_empty() {
        dirs::home_dir().ok_or("Home folder unavailable")?
    } else {
        PathBuf::from(path)
    };
    if !dir.is_absolute() {
        return Err("Enter an absolute folder path".into());
    }
    let dir = dir.canonicalize()?;
    let mut entries = Vec::new();
    let mut skipped = 0;
    for item in fs::read_dir(&dir)? {
        let Ok(item) = item else {
            skipped += 1;
            continue;
        };
        let (Ok(name), Ok(meta)) = (item.file_name().into_string(), item.metadata()) else {
            skipped += 1;
            continue;
        };
        if !meta.is_symlink() && !meta.is_dir() && !meta.is_file() {
            skipped += 1;
            continue;
        }
        entries.push(json!({"name": name, "path":item.path(), "size":meta.len(),
            "perm":mode(&meta),"mtime":modified(&meta).unwrap_or(0), "is_dir":meta.is_dir(),"is_symlink":meta.is_symlink()}));
    }
    Ok(json!({"path":dir,"parent":dir.parent(),"entries":entries,"skipped":skipped}))
}

// Yield the SFTP worker between chunks so a large move doesn't starve the terminal.
pub fn check_chunk(mut file: impl Read + Seek, offset: u64, size: u64) -> AppResult<Value> {
    let n = size
        .checked_sub(offset)
        .ok_or("Invalid move offset")?
        .min(1024 * 1024);
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = vec![0; n as usize];
    file.read_exact(&mut bytes)?;
    Ok(
        json!({"digest":base64::engine::general_purpose::STANDARD.encode(Sha256::digest(bytes)), "next":offset+n}),
    )
}

fn checked(path: &Path, directory: bool, size: u64, mtime: u64) -> AppResult<()> {
    let meta = fs::symlink_metadata(path)?;
    let matches = if directory {
        meta.is_dir()
    } else {
        meta.is_file() && meta.len() == size && modified(&meta) == Some(mtime)
    };
    if !matches || !path.is_absolute() || path.file_name().is_none() || path.canonicalize()? != path
    {
        return Err("Local item changed during move".into());
    }
    Ok(())
}

fn run(action: LocalAction) -> AppResult<Value> {
    match action {
        LocalAction::List { path } => list(&path),
        LocalAction::Stat { path } => {
            let meta = match fs::symlink_metadata(&path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
                r => r?,
            };
            Ok(
                json!({"size":meta.len(),"mtime":modified(&meta).unwrap_or(0),"is_dir":meta.is_dir(),"is_symlink":meta.is_symlink(),"perm":mode(&meta)}),
            )
        }
        LocalAction::Read { path } => text(&path),
        LocalAction::Save {
            path,
            revision,
            content,
        } => {
            if content.len() > 1048576 || content.contains('\0') {
                return Err("Only UTF-8 text up to 1 MiB can be saved".into());
            }
            let meta = metadata(&path)?;
            let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid file")?)?;
            tmp.write_all(content.as_bytes())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                tmp.as_file().set_permissions(fs::Permissions::from_mode(
                    meta.permissions().mode() & 0o777,
                ))?;
            }
            #[cfg(not(unix))]
            tmp.as_file().set_permissions(meta.permissions())?;
            tmp.as_file().sync_all()?;
            if text(&path)?["revision"].as_str() != Some(&revision) {
                return Err("Local file changed. Reopen the comparison.".into());
            }
            tmp.persist(&path).map_err(|e| e.error)?;
            text(&path)
        }
        LocalAction::Rename { path, name } => rename(&path, &name),
        LocalAction::Mkdir { path } => {
            let parent = path.parent().ok_or("Invalid folder")?;
            if !path.is_absolute() || parent.canonicalize()? != parent {
                return Err("Destination folder changed".into());
            }
            fs::create_dir(path)?;
            Ok(Value::Null)
        }
        LocalAction::Chmod {
            path,
            mode: bits,
            expected,
        } => {
            if bits > 0o7777 || mode(&metadata(&path)?) != Some(expected) {
                return Err("Invalid or changed permissions".into());
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(path, fs::Permissions::from_mode(bits))?;
                Ok(Value::Null)
            }
            #[cfg(not(unix))]
            {
                Err("POSIX permissions unavailable".into())
            }
        }
        LocalAction::Check {
            path,
            offset,
            size,
            mtime,
        } => {
            checked(Path::new(&path), false, size, mtime)?;
            check_chunk(fs::File::open(path)?, offset, size)
        }
        LocalAction::RemoveMoved {
            path,
            directory,
            size,
            mtime,
        } => {
            checked(Path::new(&path), directory, size, mtime)?;
            // Never recursively delete. Newly added children must survive.
            if directory {
                fs::remove_dir(path)?;
            } else {
                fs::remove_file(path)?;
            }
            Ok(Value::Null)
        }
    }
}

#[tauri::command]
pub async fn local_pane(window: tauri::Window, action: LocalAction) -> AppResult<Value> {
    if window.label() != "main" {
        return Err("Only the main window can browse local folders".into());
    }
    tauri::async_runtime::spawn_blocking(move || run(action))
        .await
        .map_err(|_| "Local folder operation interrupted")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guarded_save_and_rename() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        let path = dir.join("text");
        fs::write(&path, b"before").unwrap();
        let revision = text(&path).unwrap()["revision"]
            .as_str()
            .unwrap()
            .to_owned();
        let save = || {
            run(LocalAction::Save {
                path: path.clone(),
                revision: revision.clone(),
                content: "after".into(),
            })
        };
        assert_eq!(save().unwrap()["content"], "after");
        assert!(save().is_err());
        fs::write(dir.join("taken"), b"keep").unwrap();
        assert!(rename(&path, "taken").is_err());
        assert_eq!(fs::read(dir.join("taken")).unwrap(), b"keep");
        assert!(rename(&path, "../bad").is_err());
        rename(&path, "new").unwrap();
        assert_eq!(fs::read(dir.join("new")).unwrap(), b"after");
        fs::write(&path, b"binary\0data").unwrap();
        assert_eq!(text(&path).unwrap()["binary"], true);
    }
    #[test]
    fn move_checks_contents_and_preserves_changed_items() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let path = root.join("file");
        fs::write(&path, b"hello").unwrap();
        let listing = list(root.to_str().unwrap()).unwrap();
        let item = &listing["entries"][0];
        assert_eq!(item["path"], json!(path));
        let mtime = item["mtime"].as_u64().unwrap();
        let check = || {
            run(LocalAction::Check {
                path: path.to_string_lossy().into(),
                size: 5,
                mtime,
                offset: 0,
            })
        };
        let before = check().unwrap();
        assert_eq!(before["next"], 5);
        fs::write(&path, b"world!").unwrap();
        assert!(check().is_err());
        for (p, directory) in [(&path, false), (&root, true)] {
            assert!(run(LocalAction::RemoveMoved {
                path: p.to_string_lossy().into(),
                directory,
                size: 5,
                mtime
            })
            .is_err());
        }
        assert_eq!(fs::read(path).unwrap(), b"world!");
    }

    #[test]
    fn verification_chunks_are_bounded() {
        let data = vec![42; 1024 * 1024 + 1];
        let chunk =
            |offset| check_chunk(std::io::Cursor::new(&data), offset, data.len() as u64).unwrap();
        assert_eq!(chunk(0)["next"], 1024 * 1024);
        assert_ne!(chunk(0)["digest"], chunk(1024 * 1024)["digest"]);
    }
}
