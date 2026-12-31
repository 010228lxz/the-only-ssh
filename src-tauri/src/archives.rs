//! Treat archives as untrusted data. Only create plain files and directories
//! under a fresh private directory. Never apply archived permissions or links.
use crate::{error::AppResult, ssh::check_local_component};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read, Seek},
    path::{Path, PathBuf},
};

const LIMIT: u64 = 512 * 1024 * 1024;
const COUNT: usize = 10_000;
const RATIO: u64 = 200;
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Action {
    Browse {
        local: Option<PathBuf>,
    },
    Preview {
        entry: String,
    },
    Export {
        entries: Vec<String>,
        local: Option<PathBuf>,
    },
}
fn relative(name: &str) -> AppResult<PathBuf> {
    if name.len() > 4096
        || name.starts_with('/')
        || name.contains(['\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err("Unsafe archive path".into());
    }
    let mut path = PathBuf::new();
    for (i, part) in name.trim_end_matches('/').split('/').enumerate() {
        if i >= 64 {
            return Err("Archive path too deep".into());
        }
        if part == "." {
            continue;
        }
        check_local_component(part)?;
        path.push(part);
    }
    Ok(path)
}
fn unpack_tar(reader: impl Read, output: &Path, budget: u64) -> AppResult<()> {
    let mut archive = tar::Archive::new(reader.take(budget + 16 * 1024 * 1024 + 1));
    let mut left = budget;
    for (i, item) in archive.entries()?.enumerate() {
        if i >= COUNT {
            return Err("Archive exceeds 10,000 entries".into());
        }
        let mut entry = item?;
        let path = relative(
            std::str::from_utf8(&entry.path_bytes()).map_err(|_| "Non-UTF-8 archive name")?,
        )?;
        let target = output.join(path);
        let kind = entry.header().entry_type();
        if kind.is_dir() && entry.size() == 0 {
            fs::create_dir_all(target)?;
            continue;
        }
        if !kind.is_file() {
            return Err("Archive contains a link or special file".into());
        }
        let size = entry.size();
        left = left
            .checked_sub(size)
            .ok_or("Archive exceeds expansion or compression ratio limit")?;
        fs::create_dir_all(target.parent().ok_or("Invalid path")?)?;
        if io::copy(&mut entry, &mut File::create_new(target)?)? != size {
            return Err("Incomplete archive member".into());
        }
    }
    // Finish decoding, including compression checksums and padding.
    let mut rest = archive.into_inner();
    io::copy(&mut rest, &mut io::sink())?;
    if rest.limit() == 0 {
        return Err("Archive contains excessive padding or metadata".into());
    }
    Ok(())
}
fn unpack(input: &Path, output: &Path) -> AppResult<()> {
    let meta = fs::symlink_metadata(input)?;
    if !meta.is_file() || meta.len() > LIMIT {
        return Err("Choose an archive up to 512 MiB".into());
    }
    let budget = LIMIT.min(meta.len() * RATIO);
    let mut file = File::open(input)?;
    let mut header = [0; 6];
    file.read_exact(&mut header)?;
    file.rewind()?;
    if header.starts_with(b"PK") {
        return crate::staging::extract(input, output);
    }
    fs::create_dir(output)?;
    let name = input
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Invalid archive name")?;
    let lower = name.to_lowercase();
    if header.starts_with(&[0x1f, 0x8b]) {
        let gz = flate2::read::MultiGzDecoder::new(file);
        if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
            return unpack_tar(gz, output, budget);
        }
        let target = output.join(relative(
            name.get(..name.len().saturating_sub(3))
                .ok_or("Invalid gzip name")?,
        )?);
        if io::copy(&mut gz.take(budget + 1), &mut File::create_new(target)?)? > budget {
            return Err("Gzip exceeds expansion or compression ratio limit".into());
        }
        return Ok(());
    }
    if header.starts_with(b"BZh") {
        return unpack_tar(bzip2::read::MultiBzDecoder::new(file), output, budget);
    }
    if header == *b"\xfd7zXZ\0" {
        let stream = xz2::stream::Stream::new_stream_decoder(64 * 1024 * 1024, 0)
            .map_err(|_| "Cannot initialize XZ reader")?;
        return unpack_tar(
            xz2::read::XzDecoder::new_stream(file, stream),
            output,
            budget,
        );
    }
    unpack_tar(file, output, budget)
}
fn inventory(root: &Path) -> AppResult<Vec<Value>> {
    let mut rows = vec![];
    let mut dirs = vec![root.to_owned()];
    while let Some(folder) = dirs.pop() {
        for item in fs::read_dir(folder)? {
            if rows.len() >= COUNT {
                return Err("Archive exceeds 10,000 visible entries".into());
            }
            let item = item?;
            let path = item.path();
            let meta = item.metadata()?;
            if meta.is_dir() {
                dirs.push(path.clone());
            } else if !meta.is_file() {
                return Err("Unsafe entry".into());
            }
            let name = path
                .strip_prefix(root)
                .map_err(|_| "Invalid path")?
                .to_str()
                .ok_or("Invalid archive entry")?
                .replace('\\', "/");
            relative(&name)?;
            rows.push(json!({"name":name,"dir":meta.is_dir(),"size":meta.len()}));
        }
    }
    Ok(rows)
}
fn checked(root: &Path, name: &str) -> AppResult<PathBuf> {
    let path = root.join(relative(name)?);
    if !path.canonicalize()?.starts_with(root.canonicalize()?)
        || fs::symlink_metadata(&path)?.is_symlink()
    {
        return Err("Invalid archive entry".into());
    }
    Ok(path)
}
pub fn run(stage: &Path, action: Action) -> AppResult<Value> {
    let root = stage.join("browse");
    match action {
        Action::Browse { local } => {
            let input = if let Some(path) = local {
                path
            } else {
                fs::read_dir(stage.join("input"))?
                    .next()
                    .ok_or("No archive")??
                    .path()
            };
            unpack(&input, &root)?;
            Ok(json!(inventory(&root)?))
        }
        Action::Preview { entry } => {
            let path = checked(&root, &entry)?;
            if !path.is_file() {
                return Err("Choose a file".into());
            }
            let mut bytes = vec![];
            File::open(path)?.take(65537).read_to_end(&mut bytes)?;
            let truncated = bytes.len() > 65536;
            bytes.truncate(65536);
            if bytes.contains(&0) {
                return Err("Binary file. Extract to view it.".into());
            }
            Ok(json!({"text":String::from_utf8_lossy(&bytes),"truncated":truncated}))
        }
        Action::Export { entries, local } => {
            let names: HashSet<_> = entries.into_iter().collect();
            if names.is_empty() {
                return Err("Choose archive entries".into());
            }
            let parent = match &local {
                Some(path) => path.parent().ok_or("Invalid destination")?.canonicalize()?,
                None => stage.to_owned(),
            };
            let temp = tempfile::tempdir_in(parent)?;
            let mut copied = false;
            for row in inventory(&root)? {
                let name = row["name"].as_str().ok_or("Missing archive name")?;
                let mut prefix = name;
                loop {
                    if names.contains(prefix) {
                        break;
                    }
                    let Some((dir, _)) = prefix.rsplit_once('/') else {
                        prefix = "";
                        break;
                    };
                    prefix = dir;
                }
                if prefix.is_empty() {
                    continue;
                }
                let target = temp.path().join(relative(name)?);
                if row["dir"] == true {
                    fs::create_dir_all(target)?;
                } else {
                    fs::create_dir_all(target.parent().ok_or("Invalid destination")?)?;
                    io::copy(
                        &mut File::open(checked(&root, name)?)?,
                        &mut File::create_new(target)?,
                    )?;
                }
                copied = true;
            }
            if !copied {
                return Err("No matching entries".into());
            }
            if let Some(path) = local {
                let name = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .ok_or("Invalid destination")?;
                crate::panes::rename(temp.path(), name)?;
                Ok(Value::Null)
            } else {
                Ok(json!(temp.keep()))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compressed_formats_and_gzip_limit() {
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let mut archive = tar::Builder::new(Vec::new());
        let mut h = tar::Header::new_gnu();
        h.set_size(5);
        h.set_cksum();
        archive.append_data(&mut h, "text", &b"hello"[..]).unwrap();
        let data = archive.into_inner().unwrap();
        let gzip = |bytes: &[u8]| {
            let mut gz = GzEncoder::new(Vec::new(), Compression::default());
            gz.write_all(bytes).unwrap();
            gz.finish().unwrap()
        };
        let mut bz = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::default());
        bz.write_all(&data).unwrap();
        let mut xz = xz2::write::XzEncoder::new(Vec::new(), 3);
        xz.write_all(&data).unwrap();
        for (name, bytes) in [
            ("text.gz", gzip(b"hello")),
            ("text.tgz", gzip(&data)),
            ("text.tar.bz2", bz.finish().unwrap()),
            ("text.tar.xz", xz.finish().unwrap()),
        ] {
            let path = dir.join(name);
            fs::write(&path, bytes).unwrap();
            let dest = dir.join(format!("{name}.out"));
            unpack(&path, &dest).unwrap();
            assert_eq!(fs::read(dest.join("text")).unwrap(), b"hello");
        }
        let large = dir.join("large.gz");
        fs::write(&large, gzip(&vec![0; 1024 * 1024])).unwrap();
        assert!(unpack(&large, &dir.join("invalid")).is_err());
    }

    #[test]
    fn reject_tar_links() {
        let mut archive = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Symlink);
        header.set_size(0);
        archive
            .append_link(&mut header, "link", "../outside")
            .unwrap();
        let tmp = tempfile::tempdir().unwrap();
        assert!(unpack_tar(&archive.into_inner().unwrap()[..], tmp.path(), LIMIT).is_err());
        assert!(!tmp.path().join("link").is_symlink());
    }
    #[test]
    fn nested_tar_preview_and_selection() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("test.tar");
        let mut tar = tar::Builder::new(File::create(&path).unwrap());
        for name in ["nested/file", "other"] {
            let mut h = tar::Header::new_gnu();
            h.set_size(5);
            h.set_cksum();
            tar.append_data(&mut h, name, &b"hello"[..]).unwrap();
        }
        tar.finish().unwrap();
        let invoke = |action| run(tmp.path(), action);
        let rows = invoke(Action::Browse { local: Some(path) }).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 3);
        assert_eq!(
            invoke(Action::Preview {
                entry: "nested/file".into()
            })
            .unwrap()["text"],
            "hello"
        );
        let dir = tmp.path().join("out");
        invoke(Action::Export {
            entries: vec!["nested".into()],
            local: Some(dir.clone()),
        })
        .unwrap();
        assert!(dir.join("nested/file").exists());
        assert!(!dir.join("other").exists());
        for bad in ["../file", "/tmp/a", "a/../../x", "C:/file", "a\\b"] {
            assert!(relative(bad).is_err());
        }
    }
}
