//! Private scratch directories for copies, ZIP operations and editor sessions.
//! Cleanup takes an opaque id, never a path supplied by a host or the webview.
use crate::{
    error::{AppError, AppResult},
    ssh::check_local_component,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read, Write},
    path::Path,
    process::Command,
    sync::{Arc, Mutex},
    time::UNIX_EPOCH,
};
use tempfile::TempDir;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

#[derive(Default)]
pub struct Scratch(Mutex<HashMap<String, Arc<Stage>>>);

/// Keep server modes separate from the private scratch files. This works on
/// Windows too and lets us read a staged file even if its owner bit is off.
pub struct Stage {
    dir: TempDir,
    modes: Mutex<HashMap<std::path::PathBuf, u32>>,
}

impl Stage {
    pub fn new(dir: TempDir) -> Self {
        Self {
            dir,
            modes: Mutex::default(),
        }
    }

    fn path(&self) -> &Path {
        self.dir.path()
    }

    pub fn record_mode(&self, local: &Path, perm: Option<u32>, fallback: u32) {
        // Never transfer setuid, setgid or sticky privileges to a new owner.
        let mode = perm.unwrap_or(fallback) & 0o777;
        self.modes.lock().unwrap().insert(local.to_owned(), mode);
    }

    pub fn mode(&self, local: &Path) -> AppResult<u32> {
        self.modes
            .lock()
            .unwrap()
            .get(local)
            .copied()
            .ok_or_else(|| "Staged item has no source permissions".into())
    }
}

impl Scratch {
    // Only original inputs are copied as-is. ZIP results have no source mode.
    pub fn input_stage(&self, local: &str) -> Option<Arc<Stage>> {
        self.0
            .lock()
            .unwrap()
            .values()
            .find(|stage| Path::new(local).starts_with(stage.path().join("input")))
            .cloned()
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Operation {
    Prepare {
        names: Vec<String>,
    },
    Release {
        id: String,
    },
    Archive {
        id: String,
        action: crate::archives::Action,
    },
    Tar {
        id: String,
    },
    Zip {
        id: String,
    },
    Extract {
        id: String,
    },
    Compare {
        dir: String,
    },
    Launch {
        id: String,
        editor: String,
        content: String,
        extension: String,
    },
    Poll {
        id: String,
        extension: String,
    },
}

fn zip_error(e: zip::result::ZipError) -> AppError {
    AppError::other(format!("ZIP: {e}"))
}

fn compress(input: &Path, output: &Path) -> AppResult<()> {
    let mut writer = ZipWriter::new(File::create_new(output)?);
    let mut stack = vec![input.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for child in fs::read_dir(dir)? {
            let entry = child?;
            let path = entry.path();
            let rel = path
                .strip_prefix(input)
                .map_err(|_| "Invalid relative path")?
                .to_str()
                .ok_or("Non-UTF-8 path")?;
            if !cfg!(windows) && rel.contains('\\') {
                return Err("ZIP names cannot contain backslashes".into());
            }
            let name = rel.replace('\\', "/");
            let ty = entry.file_type()?;
            if ty.is_dir() {
                writer
                    .add_directory(name, SimpleFileOptions::default())
                    .map_err(zip_error)?;
                stack.push(path);
            } else if ty.is_file() {
                writer
                    .start_file(name, SimpleFileOptions::default())
                    .map_err(zip_error)?;
                io::copy(&mut File::open(path)?, &mut writer)?;
            } else {
                return Err("Links and special files cannot be archived".into());
            }
        }
    }
    writer.finish().map_err(zip_error)?;
    Ok(())
}

pub(crate) fn extract(input: &Path, output: &Path) -> AppResult<()> {
    let mut zip = ZipArchive::new(File::open(input)?).map_err(zip_error)?;
    if zip.len() > 10000 {
        return Err("ZIP exceeds 10,000 entries".into());
    }
    fs::create_dir(output)?;
    let mut limit = 512 * 1024 * 1024u64;
    for index in 0..zip.len() {
        let mut item = zip.by_index(index).map_err(zip_error)?;
        let raw_name = item.name().map_err(zip_error)?;
        let name = raw_name.trim_end_matches('/');
        if item.is_symlink()
            || item.enclosed_name().is_none()
            || name.contains('\\')
            || name.split('/').count() > 64
        {
            return Err("ZIP contains an unsafe path or link".into());
        }
        let mut target = output.to_path_buf();
        for part in name.split('/') {
            check_local_component(part)?;
            target.push(part);
        }
        if item.is_dir() {
            fs::create_dir_all(target)?;
            continue;
        }
        if item.size() > item.compressed_size().saturating_mul(200) {
            return Err("ZIP compression ratio exceeds 200 to 1".into());
        }
        if item.size() > limit {
            return Err("ZIP exceeds 512 MiB expanded".into());
        }
        fs::create_dir_all(target.parent().ok_or("Invalid ZIP path")?)?;
        let mut file = File::create_new(target)?;
        let n = io::copy(&mut Read::by_ref(&mut item).take(limit + 1), &mut file)?;
        limit = limit.checked_sub(n).ok_or("ZIP exceeds 512 MiB expanded")?;
        if n != item.size() {
            return Err("ZIP entry is incomplete".into());
        }
    }
    Ok(())
}

fn launch(app: &tauri::AppHandle, editor: &str, path: &Path) -> AppResult<()> {
    use tauri_plugin_dialog::DialogExt;
    // Never run a command, executable name or file association from a remote host.
    let program: std::path::PathBuf = match editor {
        "vscode" => if cfg!(target_os = "macos") {
            "Visual Studio Code"
        } else if cfg!(windows) {
            "Code.exe"
        } else {
            "code"
        }
        .into(),
        "cursor" => if cfg!(target_os = "macos") {
            "Cursor"
        } else if cfg!(windows) {
            "Cursor.exe"
        } else {
            "cursor"
        }
        .into(),
        "choose" => {
            let picker = app
                .dialog()
                .file()
                .set_title("Choose a trusted text editor");
            #[cfg(target_os = "macos")]
            let picker = picker.add_filter("Application", &["app"]);
            #[cfg(windows)]
            let picker = picker.add_filter("Application", &["exe"]);
            picker
                .blocking_pick_file()
                .ok_or("No editor selected")?
                .into_path()
                .map_err(|_| "Invalid application")?
        }
        _ => return Err("Unknown editor".into()),
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut c = Command::new("/usr/bin/open");
        c.arg("-a").arg(program);
        c
    };
    #[cfg(not(target_os = "macos"))]
    let mut command = Command::new(program);
    let mut child = command
        .arg(path)
        .spawn()
        .map_err(|e| format!("Could not open editor: {e}"))?;
    #[cfg(target_os = "macos")]
    if !child.wait()?.success() {
        return Err("Editor unavailable. Choose an installed application.".into());
    }
    #[cfg(not(target_os = "macos"))]
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn editor_path(dir: &Path, ext: &str) -> std::path::PathBuf {
    let safe = match ext {
        "md" | "txt" | "py" | "json" | "toml" | "rs" | "js" | "ts" | "css" | "html" | "sh"
        | "go" | "yaml" | "yml" | "conf" | "ini" | "log" => ext,
        _ => "txt",
    };
    dir.join(format!("remote.{safe}"))
}

#[tauri::command]
pub async fn local_files(
    app: tauri::AppHandle,
    state: tauri::State<'_, Scratch>,
    action: Operation,
) -> AppResult<Value> {
    let get = |id: &str| {
        state
            .0
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or("File session expired")
    };
    let unpack = matches!(action, Operation::Extract { .. });
    match action {
        Operation::Prepare { names } => {
            let id = uuid::Uuid::new_v4().to_string();
            let dir = tempfile::Builder::new().prefix("the-only-ssh-").tempdir()?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700))?;
            }
            let input = dir.path().join("input");
            fs::create_dir(&input)?;
            let mut paths = vec![];
            for name in names {
                check_local_component(&name)?;
                paths.push(input.join(name));
            }
            state
                .0
                .lock()
                .unwrap()
                .insert(id.clone(), Arc::new(Stage::new(dir)));
            Ok(json!({"id":id,"paths":paths}))
        }
        Operation::Release { id } => {
            state.0.lock().unwrap().remove(&id);
            Ok(Value::Null)
        }
        Operation::Archive { id, action } => {
            let stage = get(&id)?;
            tauri::async_runtime::spawn_blocking(move || crate::archives::run(stage.path(), action))
                .await
                .map_err(|e| e.to_string())?
        }
        Operation::Tar { id } => {
            let stage = get(&id)?;
            tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
                let output = stage.path().join("result");
                let mut builder = tar::Builder::new(File::create_new(&output)?);
                builder.follow_symlinks(false);
                builder.append_dir_all(".", stage.path().join("input"))?;
                builder.finish()?;
                Ok(json!(output))
            })
            .await
            .map_err(|e| e.to_string())?
        }
        Operation::Zip { id } | Operation::Extract { id } => {
            let dir = get(&id)?;
            let input = dir.path().join("input");
            let output = dir.path().join("result");
            tauri::async_runtime::spawn_blocking(move || -> AppResult<Value> {
                let _keep = dir;
                if let Some(file) = fs::read_dir(&input)?.next().transpose()? {
                    if unpack {
                        extract(&file.path(), &output)?;
                    } else {
                        compress(&input, &output)?;
                    }
                } else {
                    return Err("Empty selection".into());
                }
                Ok(json!(output))
            })
            .await
            .map_err(|e| e.to_string())?
        }
        Operation::Compare { dir } => {
            let mut entries = vec![];
            for child in fs::read_dir(dir)? {
                let entry = child?;
                let meta = entry.metadata()?;
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
                    .map(|t| t.as_secs());
                entries.push(json!({"name":entry.file_name().into_string().map_err(|_|"Invalid file name")?,"is_dir":meta.is_dir(),"is_symlink":meta.is_symlink(),"size":meta.len(),"mtime":mtime}));
            }
            Ok(json!(entries))
        }
        Operation::Launch {
            id,
            editor,
            content,
            extension,
        } => {
            let dir = get(&id)?;
            let path = editor_path(dir.path(), &extension);
            File::create_new(&path)?.write_all(content.as_bytes())?;
            tauri::async_runtime::spawn_blocking(move || {
                let _keep = dir;
                launch(&app, &editor, &path)
            })
            .await
            .map_err(|e| e.to_string())??;
            Ok(Value::Null)
        }
        Operation::Poll { id, extension } => {
            let dir = get(&id)?;
            let path = editor_path(dir.path(), &extension);
            if !fs::symlink_metadata(&path)?.is_file() {
                return Err("Editor file was replaced".into());
            }
            let mut text = String::new();
            File::open(path)?
                .take(1_048_577)
                .read_to_string(&mut text)?;
            if text.len() > 1_048_576 {
                return Err("Edits exceed 1 MiB".into());
            }
            Ok(json!(text))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_staged_inputs_use_source_modes_and_live_until_the_last_transfer() {
        let scratch = Scratch::default();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_owned();
        let input = root.join("input/script");
        let result = root.join("result");
        scratch
            .0
            .lock()
            .unwrap()
            .insert("job".into(), Arc::new(Stage::new(dir)));
        assert!(scratch.input_stage(result.to_str().unwrap()).is_none());
        let job = scratch.input_stage(input.to_str().unwrap()).unwrap();
        assert!(job.mode(&input).is_err());
        job.record_mode(&input, Some(0o107751), 0o600);
        scratch.0.lock().unwrap().remove("job");
        assert!(scratch.input_stage(input.to_str().unwrap()).is_none());
        assert_eq!(job.mode(&input).unwrap(), 0o751);
        assert!(root.exists());
        drop(job);
        assert!(!root.exists());
    }

    #[test]
    fn zip_roundtrip_and_traversal() {
        let d = tempfile::tempdir().unwrap();
        let path = |name: &str| d.path().join(name);
        fs::create_dir_all(path("src/nested")).unwrap();
        fs::write(path("src/nested/test.txt"), "sample").unwrap();
        compress(&path("src"), &path("ok.zip")).unwrap();
        extract(&path("ok.zip"), &path("ok")).unwrap();
        assert_eq!(
            fs::read_to_string(path("ok/nested/test.txt")).unwrap(),
            "sample"
        );
        let mut w = ZipWriter::new(File::create_new(path("bad.zip")).unwrap());
        w.start_file("../bad", SimpleFileOptions::default())
            .unwrap();
        w.finish().unwrap();
        assert!(extract(&path("bad.zip"), &path("safe")).is_err());
        assert!(!path("bad").exists());
    }
}
