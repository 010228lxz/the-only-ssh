//! Bounded inspector reads and optimistic edits on the session's SFTP channel.
use super::{check_remote_path, sftp_error, AppResult};
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use ssh2::{FileStat, OpenFlags, OpenType, RenameFlags, Sftp};
use std::{
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
};

pub const TEXT_LIMIT: u64 = 1024 * 1024;
const IMAGE_LIMIT: u64 = 4 * TEXT_LIMIT;
const TAIL_LIMIT: u64 = 64 * 1024;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FileAction {
    Read {
        path: String,
        #[serde(default)]
        tail: bool,
    },
    Save {
        path: String,
        revision: String,
        content: String,
    },
    Move {
        path: String,
        to: String,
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
    Accounts,
    Attributes {
        expected: [u32; 3],
        path: String,
        mode: u32,
        uid: Option<u32>,
        gid: Option<u32>,
    },
}

fn stat(sftp: &Sftp, path: &Path) -> AppResult<FileStat> {
    let st = sftp
        .lstat(path)
        .map_err(|e| sftp_error("Cannot inspect item", &e))?;
    if !st.is_file() && !st.is_dir() {
        return Err("Links and special files cannot be opened or edited here".into());
    }
    Ok(st)
}

fn revision(st: &FileStat, data: &[u8]) -> String {
    format!(
        "{:?}:{:?}:{:?}:{:?}:{}",
        st.perm,
        st.uid,
        st.gid,
        st.mtime,
        base64::engine::general_purpose::STANDARD.encode(Sha256::digest(data))
    )
}

fn read(sftp: &Sftp, path: &Path, tail: bool) -> AppResult<Value> {
    let st = stat(sftp, path)?;
    if !st.is_file() {
        return Err("Select a regular file".into());
    }
    let size = st.size.ok_or("File size unavailable")?;
    let image = matches!(
        path.extension()
            .and_then(|x| x.to_str())
            .unwrap_or_default()
            .to_lowercase()
            .as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp"
    );
    let limit = if tail {
        TAIL_LIMIT
    } else if image {
        IMAGE_LIMIT
    } else {
        TEXT_LIMIT
    };
    let mut file = sftp
        .open(path)
        .map_err(|e| sftp_error("Cannot open file", &e))?;
    if tail && size > limit {
        file.seek(SeekFrom::Start(size - limit))?;
    }
    let mut bytes = vec![];
    file.take(limit + 1).read_to_end(&mut bytes)?;
    let truncated = size != bytes.len() as u64 || size > limit;
    bytes.truncate(limit as usize);
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF8") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    };
    if let Some(mime) = mime {
        if truncated {
            return Err("Image exceeds the preview limit. Download to view it.".into());
        }
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        return Ok(json!({"image":format!("data:{mime};base64,{data}")}));
    }
    let rev = (!truncated && !tail).then(|| revision(&st, &bytes));
    if bytes.contains(&0) || (!truncated && std::str::from_utf8(&bytes).is_err()) {
        return Err("Binary or non-UTF-8 file. Download to open it locally.".into());
    }
    Ok(json!({"content":String::from_utf8_lossy(&bytes),"revision":rev,"truncated":truncated}))
}

fn attrs(mode: u32, uid: Option<u32>, gid: Option<u32>) -> FileStat {
    FileStat {
        size: None,
        uid,
        gid,
        perm: Some(mode),
        atime: None,
        mtime: None,
    }
}

fn move_exclusive(sftp: &Sftp, from: &Path, to: &Path) -> AppResult<()> {
    if sftp.lstat(to).is_ok() {
        return Err("Destination already exists".into());
    }
    sftp.rename(from, to, Some(RenameFlags::empty()))
        .map_err(|e| sftp_error("Cannot move item", &e))
}

fn save(sftp: &Sftp, path: &Path, expected: &str, content: String) -> AppResult<Value> {
    if content.len() as u64 > TEXT_LIMIT || content.contains('\0') {
        return Err("Only UTF-8 text up to 1 MiB can be saved".into());
    }
    let unchanged = |p: &Path| -> AppResult<()> {
        if read(sftp, p, false)?["revision"].as_str() != Some(expected) {
            return Err(
                "The remote file changed. Copy your edits before reloading the file.".into(),
            );
        }
        Ok(())
    };
    unchanged(path)?;
    let old = stat(sftp, path)?;
    let mode = old.perm.ok_or("Unknown permissions")? & 0o7777;
    let part = path.with_file_name(format!(".the-only-ssh-{}.tmp", uuid::Uuid::new_v4()));
    let backup = part.with_extension("bak");
    let mut f = sftp
        .open_mode(
            &part,
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUSIVE,
            0o600,
            OpenType::File,
        )
        .map_err(|e| sftp_error("Cannot create a sibling file", &e))?;
    let mut commit = || -> AppResult<Value> {
        f.write_all(content.as_bytes())?;
        f.close()
            .map_err(|e| sftp_error("Cannot finish writing", &e))?;
        let new = stat(sftp, &part)?;
        let owner = (new.uid, new.gid) != (old.uid, old.gid);
        let metadata = if owner {
            attrs(mode, old.uid, old.gid)
        } else {
            attrs(mode, None, None)
        };
        sftp.setstat(&part, metadata)
            .map_err(|e| sftp_error("Cannot preserve permissions", &e))?;
        let new = stat(sftp, &part)?;
        if (new.perm, new.uid, new.gid) != (old.perm, old.uid, old.gid) {
            return Err("Cannot preserve original permissions or owner".into());
        }
        // SFTP v3 has no compare-and-swap. Check the actual displaced file and
        // use no-replace renames so a concurrent creator is never overwritten.
        move_exclusive(sftp, path, &backup)?;
        if let Err(err) = unchanged(&backup).and_then(|_| move_exclusive(sftp, &part, path)) {
            if move_exclusive(sftp, &backup, path).is_err() {
                return Err(format!("{} Original preserved at {}", err, backup.display()).into());
            }
            return Err(err);
        }
        let warning = sftp
            .unlink(&backup)
            .err()
            .map(|_| format!("Original retained at {}", backup.display()));
        Ok(json!({"revision":revision(&new,content.as_bytes()),"warning":warning}))
    };
    let result = commit();
    if result.is_err() {
        let _ = sftp.unlink(&part);
    }
    result
}

// Send only names and numeric IDs to the picker.
fn accounts(sftp: &Sftp, name: &str) -> AppResult<Vec<(String, u32)>> {
    let path = Path::new(name);
    if !stat(sftp, path)?.is_file() {
        return Err("Invalid account database".into());
    }
    let mut text = String::new();
    sftp.open(path)
        .map_err(|e| sftp_error("Cannot read account names", &e))?
        .take(TEXT_LIMIT + 1)
        .read_to_string(&mut text)?;
    if text.len() as u64 > TEXT_LIMIT {
        return Err("Account list too large".into());
    }
    Ok(text
        .lines()
        .filter_map(|row| {
            let mut fields = row.split(':');
            let name = fields.next()?;
            let id = fields.nth(1)?.parse().ok()?;
            (!name.is_empty() && !name.starts_with('#') && name.len() <= 128)
                .then(|| (name.to_owned(), id))
        })
        .take(4096)
        .collect())
}

impl FileAction {
    pub(super) fn run(self, sftp: &Sftp) -> AppResult<Value> {
        let name = match &self {
            Self::Accounts => {
                return Ok(
                    json!({"users":accounts(sftp,"/etc/passwd").unwrap_or_default(),
                "groups":accounts(sftp,"/etc/group").unwrap_or_default()}),
                )
            }
            Self::Read { path, .. }
            | Self::Save { path, .. }
            | Self::Check { path, .. }
            | Self::RemoveMoved { path, .. }
            | Self::Move { path, .. }
            | Self::Attributes { path, .. } => path,
        };
        check_remote_path(name)?;
        let owned = name.clone();
        let path = Path::new(&owned);
        if path.file_name().is_none() {
            return Err("Select a file or subdirectory".into());
        }
        match self {
            Self::Read { tail, .. } => return read(sftp, path, tail),
            Self::Save {
                revision, content, ..
            } => return save(sftp, path, &revision, content),
            Self::Move { to, .. } => {
                check_remote_path(&to)?;
                move_exclusive(sftp, path, Path::new(&to))?;
            }
            Self::Check {
                offset,
                size,
                mtime,
                ..
            } => {
                check_moved(sftp, path, false, size, mtime)?;
                let file = sftp
                    .open(path)
                    .map_err(|e| sftp_error("Cannot verify contents", &e))?;
                return crate::panes::check_chunk(file, offset, size);
            }
            Self::RemoveMoved {
                directory,
                size,
                mtime,
                ..
            } => {
                check_moved(sftp, path, directory, size, mtime)?;
                if directory {
                    sftp.rmdir(path)
                } else {
                    sftp.unlink(path)
                }
                .map_err(|e| sftp_error("Could not remove copied source", &e))?;
            }
            Self::Accounts => unreachable!(),
            Self::Attributes {
                mode,
                uid,
                gid,
                expected,
                ..
            } => {
                if mode > 0o7777 || uid.is_some() != gid.is_some() {
                    return Err("Invalid permissions or owner".into());
                }
                let st = stat(sftp, path)?;
                if (st.perm, st.uid, st.gid)
                    != (Some(expected[0]), Some(expected[1]), Some(expected[2]))
                    || sftp
                        .realpath(path)
                        .map_err(|e| sftp_error("Cannot resolve path", &e))?
                        != path
                {
                    return Err(
                        "Path, permissions or ownership changed. Refresh and review again.".into(),
                    );
                }
                sftp.setstat(path, attrs(mode, uid, gid))
                    .map_err(|e| sftp_error("Cannot update permissions or owner", &e))?;
                let actual = stat(sftp, path)?;
                if actual.perm.map(|m| m & 0o7777) != Some(mode)
                    || (actual.uid, actual.gid) != (uid.or(st.uid), gid.or(st.gid))
                {
                    return Err(
                        "The server did not apply all requested attributes. Refresh to verify."
                            .into(),
                    );
                }
            }
        }
        Ok(Value::Null)
    }
}

pub(super) fn relay_read(
    sftp: &Sftp,
    file: &super::RelayFile,
    offset: u64,
) -> AppResult<(Vec<u8>, u32)> {
    check_remote_path(&file.path)?;
    let path = Path::new(&file.path);
    check_moved(sftp, path, false, file.size, file.mtime)?;
    let mut reader = sftp
        .open(path)
        .map_err(|e| sftp_error("Cannot open source file", &e))?;
    reader.seek(SeekFrom::Start(offset))?;
    let size = file
        .size
        .checked_sub(offset)
        .ok_or("Invalid relay offset")?
        .min(1024 * 1024);
    let mut data = vec![0; size as usize];
    reader.read_exact(&mut data)?;
    let after = reader
        .stat()
        .map_err(|e| sftp_error("Cannot check source file", &e))?;
    if after.size != Some(file.size) || after.mtime != Some(file.mtime) {
        return Err("Source file changed during copy".into());
    }
    Ok((data, after.perm.ok_or("Unknown permissions")?))
}

fn check_moved(sftp: &Sftp, path: &Path, directory: bool, size: u64, mtime: u64) -> AppResult<()> {
    let st = stat(sftp, path)?;
    let matches = if directory {
        st.is_dir()
    } else {
        st.is_file() && st.size == Some(size) && st.mtime == Some(mtime)
    };
    if !matches
        || sftp
            .realpath(path)
            .map_err(|e| sftp_error("Cannot resolve move path", &e))?
            != path
    {
        return Err("Remote item changed during move".into());
    }
    Ok(())
}
