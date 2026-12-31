//! Uploads and downloads.
//!
//! Files are written under a temporary name next to the destination and renamed into place when
//! complete, so a failed or cancelled transfer never leaves a truncated destination behind and an
//! overwritten file is only replaced by a complete one. Existing destinations are handled
//! according to the [`ConflictPolicy`] chosen by the user.
use super::worker::{closed_during_transfer, read_dir_raw, realpath_of, Worker};
use super::{
    check_remote_path, code, file_name, io_error, is_not_found, join_remote, sftp_error, Cmd,
    ConflictPolicy, Progress, RetryTransfer, UploadTarget,
};
use crate::error::{AppError, AppResult, ErrorKind};
use crate::events::emit;
use serde_json::json;
use ssh2::{ErrorCode, FileStat, OpenFlags, OpenType, RenameFlags, Sftp};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

const CHUNK: usize = 65536;
const MAX_DEPTH: u32 = 64;
const MAX_REPORTED_SKIPS: usize = 20;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const SCAN_DEADLINE: Duration = Duration::from_secs(60);

const S_IFMT: u32 = 0o170_000;
const S_IFSOCK: u32 = 0o140_000;
const S_IFLNK: u32 = 0o120_000;
const S_IFREG: u32 = 0o100_000;
const S_IFBLK: u32 = 0o060_000;
const S_IFDIR: u32 = 0o040_000;
const S_IFCHR: u32 = 0o020_000;
const S_IFIFO: u32 = 0o010_000;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum NodeKind {
    Dir,
    File,
    Symlink,
    Special(&'static str),
}

/// Classifies a remote entry from its mode bits. Servers that send no mode (or only permission
/// bits) are assumed to hold regular files, as before.
pub(super) fn node_kind(perm: Option<u32>) -> NodeKind {
    match perm.map_or(0, |p| p & S_IFMT) {
        S_IFDIR => NodeKind::Dir,
        S_IFLNK => NodeKind::Symlink,
        S_IFIFO => NodeKind::Special("named pipe"),
        S_IFCHR => NodeKind::Special("character device"),
        S_IFBLK => NodeKind::Special("block device"),
        S_IFSOCK => NodeKind::Special("socket"),
        S_IFREG | 0 => NodeKind::File,
        _ => NodeKind::Special("special file"),
    }
}

/// Whether `name`, received from a server, is safe to create locally as a single path component.
/// A malicious server could otherwise send names such as `..\..\x` to write outside the target.
pub(super) fn check_component_for(name: &str, windows: bool) -> Result<(), &'static str> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err("invalid file name");
    }
    if windows {
        if name
            .chars()
            .any(|c| c.is_control() || matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        {
            return Err("file name not allowed on Windows");
        }
        if name.ends_with(' ') || name.ends_with('.') {
            return Err("file name not allowed on Windows");
        }
        let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
        let b = stem.as_bytes();
        let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (b.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && (b'1'..=b'9').contains(&b[3]));
        if reserved {
            return Err("reserved file name on Windows");
        }
    }
    Ok(())
}

pub(super) fn check_component(name: &str) -> Result<(), &'static str> {
    check_component_for(name, cfg!(windows))
}

fn part_name(task_id: &str) -> String {
    format!(".the-only-ssh-{}.part", &task_id[..task_id.len().min(8)])
}

fn local_part_path(dst: &Path, task_id: &str) -> PathBuf {
    dst.with_file_name(part_name(task_id))
}

fn remote_part_path(dst: &str, task_id: &str) -> String {
    match dst.rfind('/') {
        Some(i) => format!("{}/{}", &dst[..i], part_name(task_id)),
        None => part_name(task_id),
    }
}

/// `root` + a `/`-separated relative path whose components were already validated.
fn join_local(root: &Path, rel: &str) -> PathBuf {
    rel.split('/')
        .filter(|c| !c.is_empty())
        .fold(root.to_path_buf(), |p, c| p.join(c))
}

fn exists_error(path: &str) -> AppError {
    AppError::new(ErrorKind::AlreadyExists, format!("{path} already exists"))
        .with_details(json!({ "path": path }))
}

/// Writer for an SFTP file. libssh2 reports "0 bytes" for a write whose data could only be queued
/// partly (a server whose channel window is smaller than one SFTP packet, as with Dropbear)
/// while the data stays queued, and `Write::write_all` would call that a failure. Repeating the
/// call makes libssh2 finish sending and wait for the acknowledgements. The repeat gives up when
/// nothing is accepted for `patience`.
struct SftpWriter<'a, W: Write> {
    inner: &'a mut W,
    patience: Duration,
}

impl<W: Write> Write for SftpWriter<'_, W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let started = Instant::now();
        loop {
            match self.inner.write(buf)? {
                0 if !buf.is_empty() => {
                    if started.elapsed() >= self.patience {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::TimedOut,
                            "the server stopped accepting data",
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(2));
                }
                written => return Ok(written),
            }
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

#[derive(Default)]
struct Skips {
    names: Vec<String>,
    total: u32,
}

impl Skips {
    fn add(&mut self, note: String) {
        self.total += 1;
        if self.names.len() < MAX_REPORTED_SKIPS {
            self.names.push(note);
        }
    }
}

struct Outcome {
    transferred: u64,
    total: u64,
    skips: Skips,
}

enum FileResult {
    Done { bytes: u64, total: u64 },
    Skipped,
}

struct Task<'a> {
    id: &'a str,
    name: &'a str,
    kind: &'static str,
    stage: Option<Arc<crate::staging::Stage>>,
}

struct Entry {
    path: String,
    rel: String,
    size: u64,
}

struct Scan {
    files: Vec<Entry>,
    dirs: Vec<String>,
    total: u64,
}

impl Worker {
    // The destination owns progress and cancellation. Request one bounded
    // source chunk at a time and keep servicing input and reciprocal requests.
    fn relay(
        &mut self,
        t: &Task,
        source: &std::sync::mpsc::Sender<Cmd>,
        file: &super::RelayFile,
        remote: &str,
        policy: ConflictPolicy,
    ) -> AppResult<Outcome> {
        check_remote_path(remote)?;
        let dest = Path::new(remote);
        let sftp = self.sftp()?;
        let existing = match sftp.lstat(dest) {
            Ok(st) if !st.is_file() => return Err("Destination must be a regular file".into()),
            Ok(_) if policy == ConflictPolicy::Skip => {
                let mut skips = Skips::default();
                skips.add(t.name.to_owned());
                return Ok(Outcome {
                    transferred: 0,
                    total: 0,
                    skips,
                });
            }
            Ok(st) if policy == ConflictPolicy::Overwrite => Some(st),
            Ok(_) => return Err(exists_error(remote)),
            Err(e) if is_not_found(&e) => None,
            Err(e) => return Err(sftp_error("Cannot check relay destination", &e)),
        };
        let part = remote_part_path(remote, t.id);
        let mut writer = sftp
            .open_mode(
                Path::new(&part),
                OpenFlags::CREATE | OpenFlags::EXCLUSIVE | OpenFlags::WRITE,
                0o600,
                OpenType::File,
            )
            .map_err(|e| sftp_error("Cannot create destination file", &e))?;
        let patience = Duration::from_millis(u64::from(self.timeouts.operation_ms));
        let copy = (|| -> AppResult<()> {
            let mut offset = 0;
            let mut source_mode = None;
            self.progress(t, 0, file.size);
            loop {
                self.gap(t.id)?;
                let (reply, rx) = std::sync::mpsc::channel();
                source
                    .send(Cmd::RelayRead {
                        file: file.clone(),
                        offset,
                        reply,
                    })
                    .map_err(|_| AppError::session_closed())?;
                let start = Instant::now();
                let (data, mode) = loop {
                    match rx.recv_timeout(Duration::from_millis(15)) {
                        Ok(r) => break r?,
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                            return Err(AppError::session_closed())
                        }
                        Err(_) if start.elapsed() >= patience => {
                            return Err("Timed out waiting for source server".into())
                        }
                        Err(_) => self.gap(t.id)?,
                    }
                };
                if source_mode.replace(mode).is_some_and(|old| old != mode) {
                    return Err("Source permissions changed".into());
                }
                if data.is_empty() && offset < file.size {
                    return Err(source_changed());
                }
                for bytes in data.chunks(CHUNK) {
                    self.gap(t.id)?;
                    SftpWriter {
                        inner: &mut writer,
                        patience,
                    }
                    .write_all(bytes)?;
                    offset += bytes.len() as u64;
                }
                self.progress(t, offset, file.size);
                if offset == file.size {
                    break;
                }
            }
            writer
                .close()
                .map_err(|e| sftp_error("Cannot finish relay", &e))?;
            let attrs = sftp
                .lstat(Path::new(&part))
                .map_err(|e| sftp_error("Cannot verify relay", &e))?;
            if attrs.size != Some(file.size) {
                return Err("Incomplete destination file".into());
            }
            let mode = if let Some(st) = &existing {
                st.perm.ok_or("Unknown destination permissions")? & 0o7777
            } else {
                source_mode.ok_or("Unknown source permissions")? & 0o777
            };
            set_verified_mode(&sftp, Path::new(&part), mode)?;
            self.gap(t.id)?;
            if let Some(old) = &existing {
                let now = sftp
                    .lstat(dest)
                    .map_err(|e| sftp_error("Cannot verify relay destination", &e))?;
                if (now.perm, now.size, now.mtime) != (old.perm, old.size, old.mtime) {
                    return Err("Destination changed during copy".into());
                }
            }
            Ok(())
        })();
        drop(writer);
        if let Err(e) = copy {
            let _ = sftp.unlink(Path::new(&part));
            return Err(e);
        }
        install_remote(&sftp, &part, remote, existing.is_some())?;
        Ok(Outcome {
            transferred: file.size,
            total: file.size,
            skips: Skips::default(),
        })
    }

    pub(super) fn run_queued(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Relay {
                source,
                file,
                remote,
                task_id,
                policy,
            } => {
                let name = file_name(&remote);
                self.run_task(
                    &task_id,
                    &name,
                    "upload",
                    (&remote, "", policy),
                    None,
                    |w, t| w.relay(t, &source, &file, &remote, policy),
                );
            }
            Cmd::Download {
                remote,
                local,
                task_id,
                policy,
                stage,
            } => {
                let name = file_name(&remote);
                self.run_task(
                    &task_id,
                    &name,
                    "download",
                    (&remote, &local, policy),
                    stage,
                    |w, t| w.download(t, &remote, &local, policy),
                );
            }
            Cmd::Upload {
                local,
                remote,
                task_id,
                policy,
                stage,
            } => {
                let name = file_name(&local);
                self.run_task(
                    &task_id,
                    &name,
                    "upload",
                    (&remote, &local, policy),
                    stage,
                    |w, t| w.upload(t, &local, &remote, policy),
                );
            }
            _ => {}
        }
    }

    fn run_task(
        &mut self,
        task_id: &str,
        name: &str,
        kind: &'static str,
        (remote, local, policy): (&str, &str, ConflictPolicy),
        stage: Option<Arc<crate::staging::Stage>>,
        body: impl FnOnce(&mut Worker, &Task) -> AppResult<Outcome>,
    ) {
        if self.cancelled.remove(task_id) {
            let cancelled = AppError::new(ErrorKind::Cancelled, "Transfer cancelled");
            self.emit_failed(task_id, name, kind, &cancelled, None);
            return;
        }
        let task = Task {
            id: task_id,
            name,
            kind,
            stage,
        };
        self.current_task = Some(task_id.to_string());
        self.session.set_blocking(true);
        let result = body(self, &task);
        self.session.set_blocking(false);
        self.current_task = None;
        self.cancelled.remove(task_id);
        match result {
            Ok(outcome) => {
                // Staged copies refresh once the entire operation completes.
                // Direct uploads can finish before the caller receives the task ID.
                let uploaded = kind == "upload" && policy != ConflictPolicy::Strict;
                self.emit_finished(&task, &outcome, uploaded.then_some(remote));
            }
            Err(e) => {
                self.note_failure(&e);
                // The command returns a task ID before I/O finishes. Send the original
                // endpoints with the conflict, even if the active tab has changed.
                let retry = if policy == ConflictPolicy::Fail && e.kind == ErrorKind::AlreadyExists
                {
                    e.details
                        .as_ref()
                        .and_then(|d| d["path"].as_str())
                        .map(|conflict| RetryTransfer {
                            session_id: &self.sid,
                            remote,
                            local,
                            conflict,
                        })
                } else {
                    None
                };
                self.emit_failed(task_id, name, kind, &e, retry);
            }
        }
    }

    fn progress(&self, t: &Task, transferred: u64, total: u64) {
        emit(
            &self.events,
            "transfer:progress",
            &Progress {
                retry: None,
                uploaded: None,
                task_id: t.id,
                name: t.name,
                kind: t.kind,
                transferred,
                total,
                done: false,
                error: None,
                error_kind: None,
                skipped: Vec::new(),
                skipped_total: 0,
            },
        );
    }

    fn emit_finished(&self, t: &Task, o: &Outcome, uploaded: Option<&str>) {
        emit(
            &self.events,
            "transfer:progress",
            &Progress {
                retry: None,
                uploaded: uploaded.map(|remote| UploadTarget {
                    session_id: &self.sid,
                    remote,
                }),
                task_id: t.id,
                name: t.name,
                kind: t.kind,
                transferred: o.transferred,
                total: o.total,
                done: true,
                error: None,
                error_kind: None,
                skipped: o.skips.names.clone(),
                skipped_total: o.skips.total,
            },
        );
    }

    pub(super) fn emit_failed(
        &self,
        task_id: &str,
        name: &str,
        kind: &str,
        e: &AppError,
        retry: Option<RetryTransfer<'_>>,
    ) {
        emit(
            &self.events,
            "transfer:progress",
            &Progress {
                retry,
                uploaded: None,
                task_id,
                name,
                kind,
                transferred: 0,
                total: 0,
                done: true,
                error: Some(e.message.clone()),
                error_kind: Some(e.kind),
                skipped: Vec::new(),
                skipped_total: 0,
            },
        );
    }

    /// Between chunks: keep the terminal, short commands and keepalives going, and stop when the
    /// session ends or the user cancels.
    fn gap(&mut self, task_id: &str) -> AppResult<()> {
        #[cfg(test)]
        if !self.timeouts.chunk_delay.is_zero() {
            std::thread::sleep(self.timeouts.chunk_delay);
        }
        self.session.set_blocking(false);
        self.tick();
        self.session.set_blocking(true);
        if self.closing.is_some() {
            return Err(closed_during_transfer());
        }
        if self.cancelled.contains(task_id) {
            return Err(AppError::new(ErrorKind::Cancelled, "Transfer cancelled"));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn copy_loop<R: Read, W: Write>(
        &mut self,
        t: &Task,
        src: &mut R,
        dst: &mut W,
        labels: (&str, &str),
        expected: Option<u64>,
        base: u64,
        grand: u64,
    ) -> AppResult<u64> {
        let shown_total = if grand > 0 {
            grand
        } else {
            expected.unwrap_or(0)
        };
        // Stop promptly if a regular file grows continuously during the copy.
        let mut src = src.take(expected.unwrap_or(u64::MAX).saturating_add(1));
        let mut chunk = vec![0u8; CHUNK];
        let mut transferred = 0u64;
        let mut last_emit = Instant::now();
        self.progress(t, base, shown_total);
        loop {
            let n = src
                .read(&mut chunk)
                .map_err(|e| io_error(&format!("Could not read the {}", labels.0), &e))?;
            if n == 0 {
                break;
            }
            if expected.is_some_and(|size| transferred + n as u64 > size) {
                return Err(source_changed());
            }
            dst.write_all(&chunk[..n])
                .map_err(|e| io_error(&format!("Could not write the {}", labels.1), &e))?;
            transferred += n as u64;
            if last_emit.elapsed() > PROGRESS_INTERVAL {
                self.progress(t, base + transferred, shown_total);
                last_emit = Instant::now();
            }
            self.gap(t.id)?;
        }
        if expected.is_some_and(|size| transferred != size) {
            return Err(source_changed());
        }
        self.progress(t, base + transferred, shown_total);
        Ok(transferred)
    }

    // ---- Download ----

    fn download(
        &mut self,
        t: &Task,
        remote: &str,
        local: &str,
        policy: ConflictPolicy,
    ) -> AppResult<Outcome> {
        check_remote_path(remote)?;
        let sftp = self.sftp()?;
        // `stat` follows symbolic links, so a link to a regular file downloads like the file.
        let st = sftp
            .stat(Path::new(remote))
            .map_err(|e| sftp_error("Could not read the remote item", &e))?;
        match node_kind(st.perm) {
            NodeKind::Dir if policy == ConflictPolicy::Resume => {
                Err("Only single files can be resumed".into())
            }
            NodeKind::Dir => {
                if let Some(stage) = &t.stage {
                    stage.record_mode(Path::new(local), st.perm, 0o700);
                }
                self.download_dir(t, &sftp, remote, local, policy)
            }
            NodeKind::File => {
                let mut skips = Skips::default();
                match self.download_file(t, remote, local, policy, 0, 0)? {
                    FileResult::Done { bytes, total } => Ok(Outcome {
                        transferred: bytes,
                        total,
                        skips,
                    }),
                    FileResult::Skipped => {
                        skips.add(format!("{}: already exists", t.name));
                        Ok(Outcome {
                            transferred: 0,
                            total: 0,
                            skips,
                        })
                    }
                }
            }
            NodeKind::Symlink => Err(AppError::other(format!(
                "{} is a broken symbolic link",
                t.name
            ))),
            NodeKind::Special(label) => Err(AppError::other(format!(
                "{} is a {label}; only regular files and folders can be downloaded",
                t.name
            ))),
        }
    }

    /// Resume into a chosen partial file. Only append, and verify both ends of the
    /// prefix before seeking. This is not an integrity check of the entire prefix.
    fn resume_file(&mut self, t: &Task, remote: &str, dst: &Path) -> AppResult<FileResult> {
        use std::io::{Seek, SeekFrom};
        let meta = std::fs::symlink_metadata(dst)?;
        if !meta.is_file() {
            return Err("Choose a regular partial file".into());
        }
        let offset = meta.len();
        let mut lf = std::fs::OpenOptions::new()
            .read(true)
            .append(true)
            .open(dst)?;
        let mut rf = self
            .sftp()?
            .open(Path::new(remote))
            .map_err(|e| sftp_error("Cannot open file", &e))?;
        let total = rf
            .stat()
            .ok()
            .and_then(|s| s.size)
            .ok_or("Unknown remote file size")?;
        if offset == 0 || offset >= total {
            return Err("Choose a smaller, non-empty partial file".into());
        }
        let sample = offset.min(65536);
        for pos in [0, offset - sample] {
            rf.seek(SeekFrom::Start(pos))?;
            lf.seek(SeekFrom::Start(pos))?;
            let mut local = vec![0; sample as usize];
            let mut source = vec![0; sample as usize];
            lf.read_exact(&mut local)?;
            rf.read_exact(&mut source)?;
            if local != source {
                return Err("The selected partial file does not match the remote file".into());
            }
        }
        if lf.metadata()?.len() != offset {
            return Err("Partial file changed".into());
        }
        rf.seek(SeekFrom::Start(offset))?;
        let bytes = offset
            + self.copy_loop(
                t,
                &mut rf,
                &mut lf,
                ("remote file", "local file"),
                Some(total - offset),
                offset,
                total,
            )?;
        if rf.stat().ok().and_then(|s| s.size) != Some(total) {
            return Err(source_changed());
        }
        if lf.metadata()?.len() != bytes {
            return Err("Partial file changed".into());
        }
        Ok(FileResult::Done { bytes, total })
    }

    fn download_file(
        &mut self,
        t: &Task,
        remote: &str,
        local: &str,
        policy: ConflictPolicy,
        base: u64,
        grand: u64,
    ) -> AppResult<FileResult> {
        let dst = Path::new(local);
        if policy == ConflictPolicy::Resume {
            return self.resume_file(t, remote, dst);
        }
        if std::fs::symlink_metadata(dst).is_ok() {
            match policy {
                ConflictPolicy::Fail | ConflictPolicy::Strict => return Err(exists_error(local)),
                ConflictPolicy::Skip => return Ok(FileResult::Skipped),
                ConflictPolicy::Overwrite if dst.is_dir() => {
                    return Err(AppError::new(
                        ErrorKind::Io,
                        format!("{local} is a folder and cannot be replaced by a file"),
                    ))
                }
                ConflictPolicy::Resume => return Err("Only downloads can be resumed".into()),
                ConflictPolicy::Overwrite => {}
            }
        }
        let sftp = self.sftp()?;
        let mut rf = sftp
            .open_mode(Path::new(remote), OpenFlags::READ, 0, OpenType::File)
            .map_err(|e| sftp_error("Could not open the remote file", &e))?;
        let attrs = rf
            .stat()
            .or_else(|_| sftp.stat(Path::new(remote)))
            .map_err(|e| sftp_error("Cannot inspect download source", &e))?;
        if let Some(stage) = &t.stage {
            stage.record_mode(dst, attrs.perm, 0o600);
        }
        let part = local_part_path(dst, t.id);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut lf = options
            .open(&part)
            .map_err(|e| io_error("Could not create the local file", &e))?;
        let part = tempfile::TempPath::try_from_path(part)
            .map_err(|e| io_error("Could not resolve the temporary path", &e))?;
        let copied = self.copy_loop(
            t,
            &mut rf,
            &mut lf,
            ("remote file", "local file"),
            attrs.size,
            base,
            grand,
        );
        drop(lf);
        let bytes = copied?;
        let total = attrs.size.unwrap_or(bytes);
        if attrs.size.is_some() {
            let current = rf
                .stat()
                .or_else(|_| sftp.stat(Path::new(remote)))
                .map_err(|e| sftp_error("Cannot recheck download source", &e))?;
            if current.size != attrs.size {
                return Err(source_changed());
            }
        }
        drop(rf);
        // Claim the name atomically. An existence check followed by rename can
        // still overwrite a file that appeared between those operations.
        let result = if policy == ConflictPolicy::Overwrite {
            part.persist(dst)
        } else {
            part.persist_noclobber(dst)
        };
        match result {
            Ok(()) => Ok(FileResult::Done { bytes, total }),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => match policy {
                ConflictPolicy::Skip => Ok(FileResult::Skipped),
                _ => Err(exists_error(local)),
            },
            Err(e) => Err(io_error(
                "Could not move the downloaded file into place",
                &e.error,
            )),
        }
    }

    fn scan_remote(
        &mut self,
        t: &Task,
        sftp: &Arc<Sftp>,
        root: &str,
        local_root: &Path,
        skips: &mut Skips,
    ) -> AppResult<Scan> {
        let mut scan = Scan {
            files: Vec::new(),
            dirs: vec![String::new()],
            total: 0,
        };
        let mut stack = vec![(root.to_string(), String::new(), 0u32)];
        while let Some((base, rel, depth)) = stack.pop() {
            if depth > MAX_DEPTH {
                return Err(AppError::other(format!(
                    "The folder is nested deeper than {MAX_DEPTH} levels; the download was aborted"
                )));
            }
            self.gap(t.id)?;
            let (entries, unreadable) = read_dir_raw(sftp, &base, SCAN_DEADLINE)?;
            if unreadable > 0 {
                let place = if rel.is_empty() { "." } else { rel.as_str() };
                skips.add(format!(
                    "{place}: {unreadable} item(s) with names that are not valid UTF-8"
                ));
            }
            for (name, st) in entries {
                let rrel = if rel.is_empty() {
                    name.clone()
                } else {
                    format!("{rel}/{name}")
                };
                if let Err(why) = check_component(&name) {
                    skips.add(format!("{rrel}: {why}"));
                    continue;
                }
                let rpath = join_remote(&base, &name);
                match node_kind(st.perm) {
                    NodeKind::Dir => {
                        if let Some(stage) = &t.stage {
                            stage.record_mode(&join_local(local_root, &rrel), st.perm, 0o700);
                        }
                        scan.dirs.push(rrel.clone());
                        stack.push((rpath, rrel, depth + 1));
                    }
                    NodeKind::File => {
                        let size = st.size.unwrap_or(0);
                        scan.total += size;
                        scan.files.push(Entry {
                            path: rpath,
                            rel: rrel,
                            size,
                        });
                    }
                    NodeKind::Symlink => skips.add(format!("{rrel}: symbolic link")),
                    NodeKind::Special(label) => skips.add(format!("{rrel}: {label}")),
                }
            }
        }
        Ok(scan)
    }

    fn download_dir(
        &mut self,
        t: &Task,
        sftp: &Arc<Sftp>,
        remote_root: &str,
        local_root: &str,
        policy: ConflictPolicy,
    ) -> AppResult<Outcome> {
        let lroot = Path::new(local_root);
        if let Ok(md) = std::fs::symlink_metadata(lroot) {
            if !md.is_dir() {
                return Err(AppError::new(
                    ErrorKind::Io,
                    format!("{local_root} exists and is not a folder"),
                ));
            }
            if matches!(policy, ConflictPolicy::Fail | ConflictPolicy::Strict) {
                return Err(exists_error(local_root));
            }
        }
        let mut skips = Skips::default();
        let scan = self.scan_remote(t, sftp, remote_root, lroot, &mut skips)?;
        for d in &scan.dirs {
            let p = join_local(lroot, d);
            // Parents precede children. Never merge through a symlink, or
            // reuse a folder that appeared after a strict move was approved.
            if let Err(e) = std::fs::create_dir(&p) {
                if e.kind() != std::io::ErrorKind::AlreadyExists
                    || matches!(policy, ConflictPolicy::Strict | ConflictPolicy::Fail)
                    || !std::fs::symlink_metadata(&p)?.is_dir()
                {
                    return Err(io_error(
                        &format!("Could not create the folder {}", p.display()),
                        &e,
                    ));
                }
            }
        }
        let mut grand = scan.total;
        self.progress(t, 0, grand);
        let mut done = 0u64;
        for f in &scan.files {
            self.gap(t.id)?;
            let lpath = join_local(lroot, &f.rel);
            match self.download_file(t, &f.path, &lpath.to_string_lossy(), policy, done, grand)? {
                FileResult::Done { bytes, .. } => done += bytes,
                FileResult::Skipped => {
                    grand = grand.saturating_sub(f.size);
                    skips.add(format!("{}: already exists", f.rel));
                }
            }
        }
        Ok(Outcome {
            transferred: done,
            total: grand,
            skips,
        })
    }

    // ---- Upload ----

    fn upload(
        &mut self,
        t: &Task,
        local: &str,
        remote: &str,
        policy: ConflictPolicy,
    ) -> AppResult<Outcome> {
        check_remote_path(remote)?;
        // Follows symbolic links: dropping a link to a file or folder uploads its target.
        let md =
            std::fs::metadata(local).map_err(|e| io_error("Could not read the local item", &e))?;
        if md.is_dir() {
            self.upload_dir(t, local, remote, policy)
        } else if md.is_file() {
            let mut skips = Skips::default();
            match self.upload_file(t, local, remote, policy, 0, 0)? {
                FileResult::Done { bytes, total } => Ok(Outcome {
                    transferred: bytes,
                    total,
                    skips,
                }),
                FileResult::Skipped => {
                    skips.add(format!("{}: already exists", t.name));
                    Ok(Outcome {
                        transferred: 0,
                        total: 0,
                        skips,
                    })
                }
            }
        } else {
            Err(AppError::other(format!(
                "{} is not a regular file or folder and cannot be uploaded",
                t.name
            )))
        }
    }

    fn upload_file(
        &mut self,
        t: &Task,
        local: &str,
        remote: &str,
        policy: ConflictPolicy,
        base: u64,
        grand: u64,
    ) -> AppResult<FileResult> {
        let sftp = self.sftp()?;
        let existing = match sftp.lstat(Path::new(remote)) {
            Ok(st) => Some(st),
            Err(e) if is_not_found(&e) => None,
            Err(e) => return Err(sftp_error("Could not check the destination", &e)),
        };
        let mut final_path = remote.to_string();
        // The file that will be replaced (after following a symbolic link).
        let mut replaced: Option<FileStat> = None;
        if let Some(st) = existing {
            match policy {
                ConflictPolicy::Fail | ConflictPolicy::Strict => return Err(exists_error(remote)),
                ConflictPolicy::Skip => return Ok(FileResult::Skipped),
                ConflictPolicy::Resume => return Err("Only downloads can be resumed".into()),
                ConflictPolicy::Overwrite => {}
            }
            if st.file_type().is_symlink() {
                if t.stage.is_some() {
                    return Err("Cannot merge a staged file through a symbolic link".into());
                }
                // Like an in-place upload, replace what the link points to, not the link.
                match sftp.stat(Path::new(remote)) {
                    Ok(target) if target.is_dir() => {
                        return Err(AppError::other(format!(
                            "{remote} is a link to a folder on the server"
                        )))
                    }
                    Ok(target) => {
                        final_path = realpath_of(&sftp, remote, "Could not resolve the link")?;
                        replaced = Some(target);
                    }
                    Err(_) => {}
                }
            } else if st.is_dir() {
                return Err(AppError::other(format!(
                    "A folder named {} already exists on the server",
                    file_name(remote)
                )));
            } else {
                replaced = Some(st);
            }
        }

        let mut lf = std::fs::File::open(local)
            .map_err(|e| io_error("Could not read the local file", &e))?;
        let total = lf.metadata()?.len();
        let part = remote_part_path(&final_path, t.id);
        let flags = OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUSIVE;
        let staged_mode = t
            .stage
            .as_ref()
            .map(|stage| stage.mode(Path::new(local)))
            .transpose()?;
        let mode = match &replaced {
            Some(old) => Some(old.perm.ok_or("Cannot verify original file permissions")? & 0o7777),
            None => staged_mode,
        };
        // Never truncate the original when a sibling cannot be created.
        let mut rf = sftp
            .open_mode(Path::new(&part), flags, 0o600, OpenType::File)
            .map_err(|e| sftp_error("Cannot create a temporary file beside the destination", &e))?;
        let patience = Duration::from_millis(u64::from(self.timeouts.operation_ms));
        let copied = {
            let mut writer = SftpWriter {
                inner: &mut rf,
                patience,
            };
            self.copy_loop(
                t,
                &mut lf,
                &mut writer,
                ("local file", "remote file"),
                Some(total),
                base,
                grand,
            )
        };
        let finished = match copied {
            Ok(bytes) => rf
                .close()
                .map(|_| bytes)
                .map_err(|e| sftp_error("Could not finish writing the remote file", &e)),
            Err(e) => Err(e),
        };
        drop(rf);
        let bytes = match finished {
            Ok(b) => b,
            Err(e) => {
                let _ = sftp.unlink(Path::new(&part));
                return Err(e);
            }
        };
        let verify = || -> AppResult<()> {
            if lf.metadata()?.len() != total {
                return Err(source_changed());
            }
            let attrs = sftp
                .lstat(Path::new(&part))
                .map_err(|e| sftp_error("Cannot verify upload", &e))?;
            if attrs.size.is_some_and(|size| size != bytes) {
                return Err(AppError::new(
                    ErrorKind::Integrity,
                    "The uploaded file has the wrong size",
                ));
            }
            if let Some(mode) = mode {
                set_verified_mode(&sftp, Path::new(&part), mode)?;
            }
            Ok(())
        };
        if let Err(e) = verify() {
            let _ = sftp.unlink(Path::new(&part));
            return Err(e);
        }
        if let Err(e) = install_remote(&sftp, &part, &final_path, replaced.is_some()) {
            if e.kind == ErrorKind::AlreadyExists && policy == ConflictPolicy::Skip {
                return Ok(FileResult::Skipped);
            }
            return Err(e);
        }
        Ok(FileResult::Done { bytes, total })
    }

    fn scan_local(&mut self, t: &Task, root: &Path, skips: &mut Skips) -> AppResult<Scan> {
        let mut scan = Scan {
            files: Vec::new(),
            dirs: vec![String::new()],
            total: 0,
        };
        let mut stack = vec![(root.to_path_buf(), String::new(), 0u32)];
        while let Some((dir, rel, depth)) = stack.pop() {
            if depth > MAX_DEPTH {
                return Err(AppError::other(format!(
                    "The folder is nested deeper than {MAX_DEPTH} levels; the upload was aborted"
                )));
            }
            self.gap(t.id)?;
            let rd = std::fs::read_dir(&dir).map_err(|e| {
                io_error(&format!("Could not read the folder {}", dir.display()), &e)
            })?;
            for ent in rd {
                let ent = ent.map_err(|e| io_error("Could not read a folder entry", &e))?;
                let name = match ent.file_name().into_string() {
                    Ok(n) => n,
                    Err(raw) => {
                        skips.add(format!(
                            "{}/{}: name is not valid UTF-8",
                            rel,
                            raw.to_string_lossy()
                        ));
                        continue;
                    }
                };
                let rrel = if rel.is_empty() {
                    name.clone()
                } else {
                    format!("{rel}/{name}")
                };
                let ft = ent
                    .file_type()
                    .map_err(|e| io_error(&format!("Could not inspect {rrel}"), &e))?;
                if ft.is_symlink() {
                    skips.add(format!("{rrel}: symbolic link"));
                } else if ft.is_dir() {
                    scan.dirs.push(rrel.clone());
                    stack.push((ent.path(), rrel, depth + 1));
                } else if ft.is_file() {
                    let size = ent.metadata().map(|m| m.len()).unwrap_or(0);
                    scan.total += size;
                    scan.files.push(Entry {
                        path: ent.path().to_string_lossy().to_string(),
                        rel: rrel,
                        size,
                    });
                } else {
                    skips.add(format!("{rrel}: not a regular file"));
                }
            }
        }
        Ok(scan)
    }

    fn upload_dir(
        &mut self,
        t: &Task,
        local_root: &str,
        remote_root: &str,
        policy: ConflictPolicy,
    ) -> AppResult<Outcome> {
        let sftp = self.sftp()?;
        match sftp.lstat(Path::new(remote_root)) {
            Ok(st) => {
                if !st.is_dir() {
                    return Err(AppError::other(format!(
                        "{remote_root} exists on the server and is not a folder"
                    )));
                }
                if matches!(policy, ConflictPolicy::Fail | ConflictPolicy::Strict) {
                    return Err(exists_error(remote_root));
                }
            }
            Err(e) if is_not_found(&e) => {}
            Err(e) => return Err(sftp_error("Could not check the destination", &e)),
        }
        let mut skips = Skips::default();
        let scan = self.scan_local(t, Path::new(local_root), &mut skips)?;
        let mut created = Vec::new();
        for d in &scan.dirs {
            self.gap(t.id)?;
            let rpath = if d.is_empty() {
                remote_root.to_string()
            } else {
                join_remote(remote_root, d)
            };
            // Only newly created staged directories inherit source permissions.
            // Preserve the destination's permissions during an explicit merge.
            if matches!(policy, ConflictPolicy::Overwrite | ConflictPolicy::Skip) {
                match sftp.lstat(Path::new(&rpath)) {
                    Ok(st) if st.is_dir() => continue,
                    Ok(_) => return Err(AppError::other(format!("{rpath} is not a folder"))),
                    Err(e) if is_not_found(&e) => {}
                    Err(e) => return Err(sftp_error("Cannot inspect destination folder", &e)),
                }
            }
            let mode = if t.stage.is_some() || policy == ConflictPolicy::Strict {
                0o700
            } else {
                0o755
            };
            sftp.mkdir(Path::new(&rpath), mode).map_err(|e| {
                sftp_error(&format!("Could not create the remote folder {rpath}"), &e)
            })?;
            created.push(d);
        }
        let mut grand = scan.total;
        self.progress(t, 0, grand);
        let mut done = 0u64;
        for f in &scan.files {
            self.gap(t.id)?;
            let rpath = join_remote(remote_root, &f.rel);
            match self.upload_file(t, &f.path, &rpath, policy, done, grand)? {
                FileResult::Done { bytes, .. } => done += bytes,
                FileResult::Skipped => {
                    grand = grand.saturating_sub(f.size);
                    skips.add(format!("{}: already exists", f.rel));
                }
            }
        }
        // Finish children first so a read-only parent cannot block the copy.
        if let Some(stage) = &t.stage {
            for d in created.into_iter().rev() {
                self.gap(t.id)?;
                let mode = stage.mode(&join_local(Path::new(local_root), d))?;
                let path = if d.is_empty() {
                    remote_root.to_string()
                } else {
                    join_remote(remote_root, d)
                };
                set_verified_mode(&sftp, Path::new(&path), mode)?;
            }
        }
        Ok(Outcome {
            transferred: done,
            total: grand,
            skips,
        })
    }
}

fn source_changed() -> AppError {
    AppError::new(
        ErrorKind::Integrity,
        "The source file changed size during transfer. Retry with a stable file.",
    )
}

fn set_verified_mode(sftp: &Sftp, path: &Path, mode: u32) -> AppResult<()> {
    let attrs = FileStat {
        size: None,
        uid: None,
        gid: None,
        perm: Some(mode),
        atime: None,
        mtime: None,
    };
    sftp.setstat(path, attrs)
        .map_err(|e| sftp_error("Cannot preserve permissions", &e))?;
    let actual = sftp
        .lstat(path)
        .map_err(|e| sftp_error("Cannot verify permissions", &e))?;
    if actual.perm.map(|p| p & 0o7777) != Some(mode) {
        return Err("The destination did not preserve permissions".into());
    }
    Ok(())
}

/// Moves the completed temporary file onto `dst`. An existing destination is first moved aside
/// and only deleted once the new file is in place, so it is never lost; its permissions carry over.
fn install_remote(sftp: &Sftp, part: &str, dst: &str, replaced: bool) -> AppResult<()> {
    let (part_p, dst_p) = (Path::new(part), Path::new(dst));
    let cleanup = || {
        let _ = sftp.unlink(part_p);
    };
    if !replaced {
        // ssh2 defaults to OVERWRITE. Ask for a no-replace rename and account
        // for SFTP v3 servers that report a generic failure on collision.
        return sftp
            .rename(part_p, dst_p, Some(RenameFlags::empty()))
            .map_err(|e| {
                cleanup();
                if e.code() == ErrorCode::SFTP(code::FX_FILE_ALREADY_EXISTS)
                    || sftp.lstat(dst_p).is_ok()
                {
                    exists_error(dst)
                } else {
                    sftp_error("Could not move the uploaded file into place", &e)
                }
            });
    };
    let backup = format!("{part}.old");
    let backup_p = Path::new(&backup);
    sftp.rename(dst_p, backup_p, None).map_err(|e| {
        cleanup();
        sftp_error("Could not replace the existing file", &e)
    })?;
    if let Err(e) = sftp.rename(part_p, dst_p, None) {
        let restored = sftp.rename(backup_p, dst_p, None);
        cleanup();
        let mut err = sftp_error("Could not move the uploaded file into place", &e);
        if restored.is_err() {
            err.message
                .push_str(&format!(" The original file was left at {backup}."));
        }
        return Err(err);
    }
    let _ = sftp.unlink(backup_p);
    Ok(())
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn node_kinds_follow_the_mode_bits() {
        assert_eq!(node_kind(Some(0o040755)), NodeKind::Dir);
        assert_eq!(node_kind(Some(0o100644)), NodeKind::File);
        assert_eq!(node_kind(Some(0o120777)), NodeKind::Symlink);
        assert_eq!(node_kind(Some(0o010644)), NodeKind::Special("named pipe"));
        assert_eq!(
            node_kind(Some(0o020660)),
            NodeKind::Special("character device")
        );
        assert_eq!(node_kind(Some(0o060660)), NodeKind::Special("block device"));
        assert_eq!(node_kind(Some(0o140755)), NodeKind::Special("socket"));
        // No type information: assumed to be a regular file.
        assert_eq!(node_kind(Some(0o644)), NodeKind::File);
        assert_eq!(node_kind(None), NodeKind::File);
    }

    #[test]
    fn unsafe_names_from_a_server_are_rejected() {
        for bad in ["", ".", "..", "a/b", "/etc", "a\0b"] {
            assert!(check_component_for(bad, false).is_err(), "{bad:?}");
        }
        assert!(check_component_for("..\\..\\x", true).is_err());
        assert!(check_component_for("C:evil", true).is_err());
        assert!(check_component_for("a:b", true).is_err());
        assert!(check_component_for("NUL", true).is_err());
        assert!(check_component_for("com1.txt", true).is_err());
        assert!(check_component_for("trailing.", true).is_err());
        assert!(check_component_for("pipe|name", true).is_err());
        // Fine names, including ones that are only special on Windows.
        assert!(check_component_for("report final (1).txt", false).is_ok());
        assert!(check_component_for("back\\slash", false).is_ok());
        assert!(check_component_for("report.txt", true).is_ok());
        assert!(check_component_for("com10", true).is_ok());
        assert!(check_component_for(".hidden", true).is_ok());
    }

    #[test]
    fn temporary_names_stay_next_to_the_destination() {
        assert_eq!(part_name("0123456789abcdef"), ".the-only-ssh-01234567.part");
        assert_eq!(part_name("abc"), ".the-only-ssh-abc.part");
        assert_eq!(
            remote_part_path("/home/u/file.txt", "0123456789"),
            "/home/u/.the-only-ssh-01234567.part"
        );
        assert_eq!(
            remote_part_path("/file", "0123456789"),
            "/.the-only-ssh-01234567.part"
        );
        assert_eq!(
            remote_part_path("file", "0123456789"),
            ".the-only-ssh-01234567.part"
        );
        assert_eq!(
            local_part_path(Path::new("/tmp/x/out.bin"), "0123456789"),
            Path::new("/tmp/x/.the-only-ssh-01234567.part")
        );
    }

    #[test]
    fn local_paths_are_joined_with_the_native_separator() {
        let root = Path::new("base");
        assert_eq!(
            join_local(root, "a/b/c.txt"),
            Path::new("base").join("a").join("b").join("c.txt")
        );
        assert_eq!(join_local(root, ""), PathBuf::from("base"));
    }

    #[test]
    fn skip_notes_are_capped_but_counted() {
        let mut s = Skips::default();
        for i in 0..(MAX_REPORTED_SKIPS + 5) {
            s.add(format!("n{i}"));
        }
        assert_eq!(s.names.len(), MAX_REPORTED_SKIPS);
        assert_eq!(s.total as usize, MAX_REPORTED_SKIPS + 5);
    }

    #[test]
    fn file_names_ignore_trailing_separators() {
        assert_eq!(file_name("/home/u/dir/"), "dir");
        assert_eq!(file_name("/home/u/file.txt"), "file.txt");
        assert_eq!(file_name("C:\\Users\\u\\file.txt"), "file.txt");
        assert_eq!(file_name("plain"), "plain");
        assert_eq!(file_name("/"), "/");
    }

    /// Like libssh2 with a server whose window is small: the first calls accept nothing.
    struct Hesitant {
        zeros_left: u32,
        data: Vec<u8>,
    }

    impl Write for Hesitant {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if self.zeros_left > 0 {
                self.zeros_left -= 1;
                return Ok(0);
            }
            let n = buf.len().min(10);
            self.data.extend_from_slice(&buf[..n]);
            Ok(n)
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn sftp_writes_that_report_zero_bytes_are_repeated_not_treated_as_failures() {
        let mut inner = Hesitant {
            zeros_left: 3,
            data: Vec::new(),
        };
        {
            let mut writer = SftpWriter {
                inner: &mut inner,
                patience: Duration::from_secs(5),
            };
            writer.write_all(&[7u8; 35]).unwrap();
        }
        assert_eq!(inner.data, vec![7u8; 35]);
    }

    #[test]
    fn a_server_that_never_accepts_data_ends_in_a_timeout() {
        let mut inner = Hesitant {
            zeros_left: u32::MAX,
            data: Vec::new(),
        };
        let mut writer = SftpWriter {
            inner: &mut inner,
            patience: Duration::from_millis(50),
        };
        let err = writer.write_all(b"data").unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
    }
}
