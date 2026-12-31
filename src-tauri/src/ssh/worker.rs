//! The per-connection worker loop.
use super::{
    check_remote_path, code, is_eagain, is_fatal, is_not_found, join_remote, sftp_error,
    CloseReason, Closer, Cmd, FileEntry, ListResult, MonitorError, MonitorPayload, RemoteStat,
    TermClosed, TermData, Timeouts,
};
use crate::error::{AppError, AppResult, ErrorKind};
use crate::events::{emit, Events};
use crate::monitor::{self, MonState};
use base64::Engine;
use ssh2::{Channel, ErrorCode, ExtendedData, FileStat, Session, Sftp};
use std::collections::{HashSet, VecDeque};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::mpsc::{Receiver, TryRecvError};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

const IDLE_SLEEP: Duration = Duration::from_millis(5);
/// Input buffered for a stalled channel; reject larger pending writes instead of growing forever.
const MAX_PENDING_INPUT: usize = 8 * 1024 * 1024;
/// Channel reads per service pass, so a flood of output cannot starve input and commands.
const MAX_READS_PER_TICK: usize = 8;
const LIST_DEADLINE: Duration = Duration::from_secs(60);
const SYMLINK_LOOKUP_LIMIT: usize = 100;
const SYMLINK_LOOKUP_BUDGET: Duration = Duration::from_millis(2500);
const GRACEFUL_CLOSE_MS: u32 = 5_000;
const CLEANUP_TIMEOUT_MS: u32 = 2_000;

pub(super) struct Worker {
    pub(super) events: Events,
    pub(super) sid: String,
    pub(super) session: Session,
    channel: Channel,
    pub(super) sftp: Option<Arc<Sftp>>,
    rx: Receiver<Cmd>,
    /// Transfers waiting for their turn; they run one at a time.
    pub(super) queue: VecDeque<Cmd>,
    buf: Vec<u8>,
    pending_input: Vec<u8>,
    pending_pos: usize,
    pending_resize: Option<(u32, u32)>,
    tunnels: super::tunnels::Tunnels,
    admin: Option<super::admin::Job>,
    streams: super::streams::Streams,
    mon: Option<Channel>,
    mon_state: MonState,
    pub(super) cancelled: HashSet<String>,
    pub(super) current_task: Option<String>,
    next_keepalive: Instant,
    /// Set by a service pass that moved data: more is probably waiting, so do not sleep.
    busy: bool,
    pub(super) closing: Option<CloseReason>,
    closer: Closer,
    pub(super) timeouts: Timeouts,
}

impl Worker {
    pub(super) fn new(
        events: Events,
        sid: String,
        session: Session,
        channel: Channel,
        rx: Receiver<Cmd>,
        closer: Closer,
        timeouts: Timeouts,
    ) -> Self {
        Self {
            events,
            sid,
            session,
            channel,
            sftp: None,
            rx,
            queue: VecDeque::new(),
            buf: vec![0u8; 32768],
            pending_input: Vec::new(),
            pending_pos: 0,
            pending_resize: None,
            tunnels: Default::default(),
            admin: None,
            streams: Default::default(),
            mon: None,
            mon_state: MonState::default(),
            cancelled: HashSet::new(),
            current_task: None,
            next_keepalive: Instant::now(),
            busy: false,
            closing: None,
            closer,
            timeouts,
        }
    }

    /// Runs until the session ends, then tears everything down and reports why.
    pub(super) fn run(mut self) {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.main_loop()));
        let reason = match outcome {
            Ok(()) => self.closing.take().unwrap_or(CloseReason::User),
            Err(_) => CloseReason::Internal("The connection thread crashed unexpectedly".into()),
        };
        self.shutdown(reason);
    }

    fn main_loop(&mut self) {
        while self.closing.is_none() {
            self.tick();
            if self.closing.is_some() {
                break;
            }
            match self.queue.pop_front() {
                Some(cmd) => self.run_queued(cmd),
                None if self.busy => {}
                None => std::thread::sleep(IDLE_SLEEP),
            }
        }
    }

    pub(super) fn close(&mut self, reason: CloseReason) {
        if self.closing.is_none() {
            self.closing = Some(reason);
        }
    }

    fn shutdown(&mut self, reason: CloseReason) {
        let (kind, message) = reason.payload();
        emit(
            &self.events,
            "term:closed",
            &TermClosed {
                session_id: &self.sid,
                reason: kind,
                message,
            },
        );
        self.tunnels = Default::default();
        self.admin = None;
        self.streams.stop(&self.events, &self.sid, None);
        // Anything still waiting gets an answer instead of hanging.
        while let Ok(cmd) = self.rx.try_recv() {
            self.queue.push_back(cmd);
        }
        for cmd in std::mem::take(&mut self.queue) {
            self.reject(cmd);
        }
        if matches!(reason, CloseReason::User | CloseReason::RemoteClosed) {
            self.session.set_blocking(true);
            self.session.set_timeout(GRACEFUL_CLOSE_MS);
            if let Some(mut ch) = self.mon.take() {
                let _ = ch.close();
            }
            let _ = self.channel.close();
            self.sftp = None;
            let _ = self.session.disconnect(None, "Closed by the user", None);
        } else {
            // The connection is broken: make every teardown call fail fast instead of waiting.
            self.closer.abort();
        }
        self.mon = None;
        self.sftp = None;
        self.closer.finish();
    }

    /// Answers a command that will never run.
    fn reject(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Tunnel { reply, .. } | Cmd::Admin { reply, .. } | Cmd::File { reply, .. } => {
                let _ = reply.send(Err(AppError::session_closed()));
            }
            Cmd::List { reply, .. } => {
                let _ = reply.send(Err(AppError::session_closed()));
            }
            Cmd::Stat { reply, .. } => {
                let _ = reply.send(Err(AppError::session_closed()));
            }
            Cmd::Stream { reply, .. }
            | Cmd::Input { reply, .. }
            | Cmd::Mkdir { reply, .. }
            | Cmd::Remove { reply, .. } => {
                let _ = reply.send(Err(AppError::session_closed()));
            }
            Cmd::Download {
                remote, task_id, ..
            } => {
                let name = super::file_name(&remote);
                self.emit_failed(&task_id, &name, "download", &closed_during_transfer(), None);
            }
            Cmd::Relay {
                remote, task_id, ..
            } => {
                self.emit_failed(
                    &task_id,
                    &super::file_name(&remote),
                    "upload",
                    &closed_during_transfer(),
                    None,
                );
            }
            Cmd::Upload { local, task_id, .. } => {
                let name = super::file_name(&local);
                self.emit_failed(&task_id, &name, "upload", &closed_during_transfer(), None);
            }
            _ => {}
        }
    }

    /// One non-blocking service pass. Safe to call between the chunks of a transfer.
    pub(super) fn tick(&mut self) {
        self.busy = false;
        self.pump_terminal();
        if self.closing.is_some() {
            return;
        }
        self.flush_input();
        self.apply_resize();
        self.pump_monitor();
        self.keepalive();
        self.busy |= self.tunnels.pump(&self.session);
        super::admin::Job::pump(&mut self.admin);
        self.streams.pump(&self.events, &self.sid);
        loop {
            match self.rx.try_recv() {
                Ok(cmd) => self.handle(cmd),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.close(CloseReason::User);
                    break;
                }
            }
            if self.closing.is_some() {
                break;
            }
        }
    }

    fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Input { data, reply } => {
                if !reply.is_closed() {
                    let _ = reply.send(self.queue_input(&data));
                }
            }
            Cmd::Stream { id, action, reply } => {
                if reply.is_closed() {
                    return;
                }
                let result = self.blocking(|w| w.streams.start(&w.session, id.clone(), action));
                if reply.send(result).is_err() {
                    self.streams.stop(&self.events, &self.sid, Some(&id));
                }
            }
            Cmd::StopStream { id } => self.streams.stop(&self.events, &self.sid, Some(&id)),
            Cmd::Resize(cols, rows) => self.pending_resize = Some((cols, rows)),
            Cmd::MonitorStart => self.start_monitor(),
            Cmd::MonitorStop => self.stop_monitor(),
            Cmd::Disconnect => self.close(CloseReason::User),
            Cmd::Cancel { task_id } => {
                let running = self.current_task.as_deref() == Some(task_id.as_str());
                let queued = self.queue.iter().any(|c| match c {
                    Cmd::Relay { task_id: t, .. }
                    | Cmd::Download { task_id: t, .. }
                    | Cmd::Upload { task_id: t, .. } => *t == task_id,
                    _ => false,
                });
                if running || queued {
                    self.cancelled.insert(task_id);
                }
            }
            Cmd::Tunnel { action, reply } => {
                let result = self.blocking(|w| w.tunnels.action(&w.session, action));
                self.answer(reply, result);
            }
            Cmd::Admin { action, reply } => {
                if self.admin.is_some() {
                    self.answer(reply, Err("A server operation is still running".into()))
                } else {
                    self.admin =
                        self.blocking(|w| super::admin::Job::start(&w.session, action, reply));
                }
            }
            Cmd::File { action, reply } => {
                let result = self.blocking(|w| action.run(&*w.sftp()?));
                self.answer(reply, result);
            }
            Cmd::List { path, reply } => {
                let result = self.blocking(|w| w.list(&path));
                self.answer(reply, result);
            }
            Cmd::Stat { paths, reply } => {
                let result = self.blocking(|w| w.stat_paths(&paths));
                self.answer(reply, result);
            }
            Cmd::Mkdir { path, reply } => {
                let result = self.blocking(|w| w.mkdir(&path));
                self.answer(reply, result);
            }
            Cmd::Remove {
                path,
                is_dir,
                reply,
            } => {
                let result = self.blocking(|w| w.remove(&path, is_dir));
                self.answer(reply, result);
            }
            Cmd::RelayRead {
                file,
                offset,
                reply,
            } => {
                let result =
                    self.blocking(|w| super::files::relay_read(&*w.sftp()?, &file, offset));
                let _ = reply.send(result);
            }
            cmd @ (Cmd::Relay { .. } | Cmd::Download { .. } | Cmd::Upload { .. }) => {
                self.queue.push_back(cmd)
            }
        }
    }

    /// Replies first, then reacts to a failure (which may take a moment to clean up).
    fn answer<T>(&mut self, reply: oneshot::Sender<AppResult<T>>, result: AppResult<T>) {
        let failure = result.as_ref().err().cloned();
        let _ = reply.send(result);
        if let Some(e) = failure {
            self.note_failure(&e);
        }
    }

    /// Runs `f` with the session in blocking mode (bounded by the session timeout).
    pub(super) fn blocking<T>(&mut self, f: impl FnOnce(&mut Worker) -> T) -> T {
        let was_blocking = self.session.is_blocking();
        self.session.set_blocking(true);
        let out = f(self);
        self.session.set_blocking(was_blocking);
        out
    }

    /// A timed-out SFTP call may leave the subsystem channel in an undefined state: start over
    /// with a fresh one next time. The same goes for a lost SFTP channel (its server process
    /// ended): libssh2 reports that like a lost connection, but only the terminal channel can
    /// tell the difference. If the transport is really gone, the next read of the terminal fails
    /// and ends the session; otherwise a new SFTP channel is opened on demand and the shell lives on.
    pub(super) fn note_failure(&mut self, e: &AppError) {
        if matches!(e.kind, ErrorKind::Timeout | ErrorKind::SessionClosed) {
            // Closing the channel talks to the (unresponsive) server: do not wait long for it.
            self.session.set_timeout(CLEANUP_TIMEOUT_MS);
            self.sftp = None;
            self.session.set_timeout(self.timeouts.operation_ms);
        }
    }

    pub(super) fn sftp(&mut self) -> AppResult<Arc<Sftp>> {
        if let Some(s) = &self.sftp {
            return Ok(s.clone());
        }
        let sftp = Arc::new(
            self.session
                .sftp()
                .map_err(|e| sftp_error("Could not open the SFTP subsystem", &e))?,
        );
        self.sftp = Some(sftp.clone());
        Ok(sftp)
    }

    // ---- Terminal ----

    fn emit_term(&self, n: usize) {
        emit(
            &self.events,
            "term:data",
            &TermData {
                session_id: &self.sid,
                data: base64::engine::general_purpose::STANDARD.encode(&self.buf[..n]),
            },
        );
    }

    fn pump_terminal(&mut self) {
        for _ in 0..MAX_READS_PER_TICK {
            let n = match self.channel.read(&mut self.buf) {
                Ok(0) => {
                    if self.channel.eof() {
                        self.close(CloseReason::RemoteClosed);
                    }
                    break;
                }
                Ok(n) => n,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(e) => {
                    self.close(CloseReason::ConnectionLost(format!(
                        "Reading from the server failed: {e}"
                    )));
                    return;
                }
            };
            self.busy = true;
            self.emit_term(n);
        }
        for _ in 0..MAX_READS_PER_TICK {
            let mut stderr = self.channel.stderr();
            match stderr.read(&mut self.buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    self.busy = true;
                    self.emit_term(n);
                }
            }
        }
    }

    fn queue_input(&mut self, data: &[u8]) -> AppResult<()> {
        let pending = self.pending_input.len() - self.pending_pos;
        if data.len() > MAX_PENDING_INPUT - pending {
            return Err("Terminal input buffer full. Input was not queued.".into());
        }
        if self.pending_pos > 0
            && (pending == 0 || self.pending_input.len() + data.len() > MAX_PENDING_INPUT)
        {
            self.pending_input.drain(..self.pending_pos);
            self.pending_pos = 0;
        }
        self.pending_input.extend_from_slice(data);
        Ok(())
    }

    /// Writes as much buffered input as the channel accepts; the rest waits for the next pass
    /// (terminal output keeps flowing in the meantime).
    fn flush_input(&mut self) {
        while self.pending_pos < self.pending_input.len() {
            match self.channel.write(&self.pending_input[self.pending_pos..]) {
                Ok(0) => break,
                Ok(n) => self.pending_pos += n,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(e) => {
                    self.pending_input.clear();
                    self.pending_pos = 0;
                    self.close(CloseReason::ConnectionLost(format!(
                        "Writing to the server failed: {e}"
                    )));
                    return;
                }
            }
        }
        if self.pending_pos == self.pending_input.len() {
            self.pending_input.clear();
            self.pending_pos = 0;
        }
    }

    fn apply_resize(&mut self) {
        if let Some((cols, rows)) = self.pending_resize {
            match self.channel.request_pty_size(cols, rows, None, None) {
                Err(e) if is_eagain(&e) => {}
                _ => self.pending_resize = None,
            }
        }
    }

    /// Sends an SSH keepalive every `keepalive_secs`: idle connections survive NAT devices and a
    /// vanished peer turns into a transport error. libssh2's keepalive timer is only armed for
    /// the duration of the call. While it is armed, every blocking wait is cut short at the next
    /// keepalive instead of lasting for the whole session timeout, and the replies it asks for
    /// would pile up in libssh2's packet queue because nothing ever consumes them.
    fn keepalive(&mut self) {
        let now = Instant::now();
        if now < self.next_keepalive {
            return;
        }
        self.session
            .set_keepalive(false, self.timeouts.keepalive_secs.max(1));
        let sent = self.session.keepalive_send();
        self.session.set_keepalive(false, 0);
        match sent {
            Ok(secs) => self.next_keepalive = now + Duration::from_secs(u64::from(secs.max(1))),
            Err(e) if is_eagain(&e) => self.next_keepalive = now + Duration::from_millis(50),
            Err(e) => self.close(CloseReason::ConnectionLost(format!(
                "Keepalive failed: {}",
                e.message()
            ))),
        }
    }

    // ---- Monitor ----

    fn start_monitor(&mut self) {
        if self.mon.is_some() {
            return;
        }
        let command = monitor::command();
        let started = self.blocking(|w| {
            let mut ch = w.session.channel_session()?;
            // Unread stderr would eventually exhaust the channel window and stall the script.
            ch.handle_extended_data(ExtendedData::Ignore)?;
            ch.exec(&command)?;
            Ok::<_, ssh2::Error>(ch)
        });
        match started {
            Ok(ch) => {
                self.mon_state.reset();
                self.mon = Some(ch);
            }
            Err(e) => {
                self.emit_monitor_error(format!("Could not start monitoring: {}", e.message()));
                if is_fatal(&e) {
                    self.close(CloseReason::ConnectionLost(e.message().to_string()));
                }
            }
        }
    }

    fn stop_monitor(&mut self) {
        if let Some(mut ch) = self.mon.take() {
            let _ = self.blocking(|_| ch.close());
        }
        self.mon_state.reset();
    }

    fn emit_monitor_error(&self, error: String) {
        emit(
            &self.events,
            "monitor:error",
            &MonitorError {
                session_id: &self.sid,
                error,
            },
        );
    }

    fn pump_monitor(&mut self) {
        let Some(ch) = self.mon.as_mut() else { return };
        let mut dead = false;
        for _ in 0..MAX_READS_PER_TICK {
            match ch.read(&mut self.buf) {
                Ok(0) => {
                    dead = ch.eof();
                    break;
                }
                Ok(n) => {
                    for stats in self.mon_state.feed(&self.buf[..n]) {
                        emit(
                            &self.events,
                            "monitor:stats",
                            &MonitorPayload {
                                session_id: &self.sid,
                                stats,
                            },
                        );
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(_) => {
                    dead = true;
                    break;
                }
            }
        }
        if dead {
            self.mon = None;
            self.mon_state.reset();
            self.emit_monitor_error(
                "The monitor channel was closed (the server may not support /proc or restricts commands)"
                    .into(),
            );
        }
    }

    // ---- Short SFTP commands (run in blocking mode) ----

    pub(super) fn list(&mut self, path: &str) -> AppResult<ListResult> {
        check_remote_path(path)?;
        let sftp = self.sftp()?;
        let real_str = realpath_of(
            &sftp,
            if path.is_empty() { "." } else { path },
            "Path not found",
        )?;
        let (raw, skipped) = read_dir_raw(&sftp, &real_str, LIST_DEADLINE)?;

        let mut entries: Vec<FileEntry> = raw
            .into_iter()
            .map(|(name, st)| FileEntry {
                path: join_remote(&real_str, &name),
                is_dir: st.is_dir(),
                is_symlink: st.file_type().is_symlink(),
                link_unresolved: false,
                size: st.size.unwrap_or(0),
                mtime: st.mtime.unwrap_or(0),
                perm: st.perm.unwrap_or(0),
                uid: st.uid.unwrap_or(0),
                gid: st.gid.unwrap_or(0),
                name,
            })
            .collect();

        // READDIR reports the link itself, not what it points to. Look the targets up so that
        // links to folders open like folders; a budget keeps huge listings (e.g. /usr/bin)
        // fast, the rest are resolved when the user opens them.
        let started = Instant::now();
        let mut looked_up = 0;
        for entry in entries.iter_mut().filter(|e| e.is_symlink) {
            if looked_up >= SYMLINK_LOOKUP_LIMIT || started.elapsed() > SYMLINK_LOOKUP_BUDGET {
                entry.link_unresolved = true;
                continue;
            }
            looked_up += 1;
            match sftp.stat(Path::new(&entry.path)) {
                Ok(target) => {
                    entry.is_dir = target.is_dir();
                    if !entry.is_dir {
                        entry.size = target.size.unwrap_or(entry.size);
                        entry.mtime = target.mtime.unwrap_or(entry.mtime);
                    }
                }
                Err(e) if is_fatal(&e) || e.code() == ErrorCode::Session(code::TIMEOUT) => {
                    return Err(sftp_error("Could not read the directory", &e));
                }
                // A dangling link stays what READDIR said it is.
                Err(_) => {}
            }
        }

        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(ListResult {
            path: real_str,
            entries,
            skipped,
        })
    }

    pub(super) fn stat_paths(&mut self, paths: &[String]) -> AppResult<Vec<Option<RemoteStat>>> {
        for p in paths {
            check_remote_path(p)?;
        }
        let sftp = self.sftp()?;
        let mut out = Vec::with_capacity(paths.len());
        for p in paths {
            match sftp.lstat(Path::new(p)) {
                Ok(st) => {
                    let is_symlink = st.file_type().is_symlink();
                    let is_dir = if is_symlink {
                        sftp.stat(Path::new(p)).map(|t| t.is_dir()).unwrap_or(false)
                    } else {
                        st.is_dir()
                    };
                    out.push(Some(RemoteStat {
                        is_dir,
                        is_symlink,
                        size: st.size.unwrap_or(0),
                        mtime: st.mtime.unwrap_or(0),
                    }));
                }
                Err(e) if is_not_found(&e) => out.push(None),
                Err(e) => return Err(sftp_error(&format!("Could not look up {p}"), &e)),
            }
        }
        Ok(out)
    }

    fn mkdir(&mut self, path: &str) -> AppResult<()> {
        check_remote_path(path)?;
        let sftp = self.sftp()?;
        sftp.mkdir(Path::new(path), 0o755)
            .map_err(|e| sftp_error("Could not create the folder", &e))
    }

    fn remove(&mut self, path: &str, is_dir: bool) -> AppResult<()> {
        check_remote_path(path)?;
        let sftp = self.sftp()?;
        if is_dir {
            sftp.rmdir(Path::new(path))
                .map_err(|e| sftp_error("Could not delete the folder", &e))
        } else {
            sftp.unlink(Path::new(path))
                .map_err(|e| sftp_error("Could not delete the file", &e))
        }
    }
}

/// `Sftp::realpath` as a string. ssh2 converts the answer with `unwrap()` on Windows, so a name
/// that is not valid UTF-8 would panic: that is reported as an error instead.
pub(super) fn realpath_of(sftp: &Sftp, path: &str, context: &str) -> AppResult<String> {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        sftp.realpath(Path::new(path))
    }));
    match result {
        Err(_) => Err(AppError::other(
            "The path contains a name that is not valid UTF-8",
        )),
        Ok(Ok(real)) => Ok(real.to_string_lossy().into_owned()),
        Ok(Err(e)) => Err(sftp_error(context, &e)),
    }
}

/// Reads a whole directory with the low-level API so a stalled server cannot hold the worker
/// for longer than `deadline`. `.` and `..` are left out; names are returned as sent. The second
/// value counts entries that were left out because their names cannot be represented.
pub(super) fn read_dir_raw(
    sftp: &Sftp,
    path: &str,
    deadline: Duration,
) -> AppResult<(Vec<(String, FileStat)>, u32)> {
    let mut dir = sftp
        .opendir(Path::new(path))
        .map_err(|e| sftp_error("Could not open the directory", &e))?;
    let started = Instant::now();
    let mut out = Vec::new();
    let mut skipped = 0u32;
    loop {
        // ssh2 converts names with `unwrap()` on Windows, so a name that is not valid UTF-8 would
        // panic. The entry has been consumed by then, so the listing simply goes on without it.
        let item = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| dir.readdir()));
        match item {
            Err(_) => skipped = skipped.saturating_add(1),
            Ok(Ok((name, stat))) => {
                let name = name.to_string_lossy().to_string();
                if name != "." && name != ".." {
                    out.push((name, stat));
                }
            }
            // The end of the listing is reported as a "file" error.
            Ok(Err(e)) if e.code() == ErrorCode::Session(code::FILE) => break,
            Ok(Err(e)) => return Err(sftp_error("Could not read the directory", &e)),
        }
        if started.elapsed() > deadline {
            return Err(AppError::new(
                ErrorKind::Timeout,
                "Reading the directory took too long",
            ));
        }
    }
    Ok((out, skipped))
}

pub(super) fn closed_during_transfer() -> AppError {
    AppError::new(
        ErrorKind::SessionClosed,
        "The connection was closed; the transfer was cancelled",
    )
}
