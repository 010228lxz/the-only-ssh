//! Local browser and bounded verification shared by both sides of a move.
use crate::error::AppResult;
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LocalAction {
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
            "mtime":modified(&meta).unwrap_or(0), "is_dir":meta.is_dir(),"is_symlink":meta.is_symlink()}));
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
