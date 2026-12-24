//! A local shell owns a PTY and never enters the SSH, SFTP or monitoring worker.
use crate::{
    error::{AppError, AppResult},
    events::{emit, Events},
    ssh::{TermClosed, TermData},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{mpsc, Arc, Mutex},
    thread,
};

struct Shell {
    master: Box<dyn MasterPty + Send>,
    input: mpsc::SyncSender<Vec<u8>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}
impl Drop for Shell {
    fn drop(&mut self) {
        let _ = self.killer.kill();
    }
}
#[derive(Default)]
pub struct Shells(Arc<Mutex<HashMap<String, Shell>>>);
pub fn owns(id: &str) -> bool {
    id.starts_with("local-")
}
fn size(cols: u32, rows: u32) -> PtySize {
    PtySize {
        cols: cols.clamp(2, 1024) as u16,
        rows: rows.clamp(1, 512) as u16,
        ..Default::default()
    }
}
fn failure(e: impl std::fmt::Display) -> AppError {
    AppError::other(format!("Local terminal: {e}"))
}
impl Shells {
    pub fn close(&self, id: &str) {
        self.0.lock().unwrap().remove(id);
    }
    pub fn write(&self, id: &str, data: &str) -> AppResult<()> {
        let guard = self.0.lock().unwrap();
        let shell = guard.get(id).ok_or_else(AppError::session_closed)?;
        shell
            .input
            .try_send(data.as_bytes().to_vec())
            .map_err(failure)
    }
    pub fn resize(&self, id: &str, cols: u32, rows: u32) -> AppResult<()> {
        self.0
            .lock()
            .unwrap()
            .get(id)
            .ok_or_else(AppError::session_closed)?
            .master
            .resize(size(cols, rows))
            .map_err(failure)
    }
    fn start(&self, events: Events, cols: u32, rows: u32) -> AppResult<String> {
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(failure)?;
        let mut reader = pair.master.try_clone_reader().map_err(failure)?;
        let mut writer = pair.master.take_writer().map_err(failure)?;
        #[cfg(windows)]
        let mut cmd = CommandBuilder::new("powershell.exe");
        #[cfg(not(windows))]
        let mut cmd = CommandBuilder::new_default_prog();
        if let Some(home) = dirs::home_dir() {
            cmd.cwd(home);
        }
        cmd.env("TERM", "xterm-256color");
        let mut child = pair.slave.spawn_command(cmd).map_err(failure)?;
        drop(pair.slave);
        let (input, queue) = mpsc::sync_channel::<Vec<u8>>(256);
        let shell = Shell {
            master: pair.master,
            input,
            killer: child.clone_killer(),
        };
        let id = format!("local-{}", uuid::Uuid::new_v4());
        let sid = id.clone();
        thread::Builder::new()
            .name("pty-input".into())
            .spawn(move || {
                for data in queue {
                    if writer.write_all(&data).is_err() {
                        break;
                    }
                }
            })?;
        self.0.lock().unwrap().insert(id.clone(), shell);
        let shells = Arc::downgrade(&self.0);
        let reader_thread = thread::Builder::new()
            .name("pty-output".into())
            .spawn(move || {
                let mut buf = [0; 16384];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => emit(
                            &events,
                            "term:data",
                            &TermData {
                                session_id: &sid,
                                data: STANDARD.encode(&buf[..n]),
                            },
                        ),
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
                // Drop the signaller before reaping the child so a recycled PID
                // can never be signalled on a later tab close.
                let removed = shells
                    .upgrade()
                    .and_then(|owner| owner.lock().unwrap().remove(&sid));
                let closed_by_user = removed.is_none();
                drop(removed);
                let _ = child.wait();
                emit(
                    &events,
                    "term:closed",
                    &TermClosed {
                        session_id: &sid,
                        reason: if closed_by_user {
                            "user"
                        } else {
                            "remote_closed"
                        },
                        message: None,
                    },
                );
            });
        if let Err(e) = reader_thread {
            self.close(&id);
            return Err(e.into());
        }
        Ok(id)
    }
}

#[tauri::command]
pub async fn open_local(
    app: tauri::AppHandle,
    local: tauri::State<'_, Shells>,
    cols: u32,
    rows: u32,
) -> AppResult<String> {
    local.start(Arc::new(app), cols, rows)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::events::EventSink;
    struct Sink(mpsc::Sender<Vec<u8>>);
    impl EventSink for Sink {
        fn emit_json(&self, event: &str, value: serde_json::Value) {
            if event == "term:data" {
                let _ = self
                    .0
                    .send(STANDARD.decode(value["data"].as_str().unwrap()).unwrap());
            }
        }
    }
    #[test]
    fn terminal_runs_resizes_and_closes() {
        let (tx, rx) = mpsc::channel();
        let shells = Shells::default();
        let id = shells.start(Arc::new(Sink(tx)), 80, 24).unwrap();
        shells.resize(&id, 99, 37).unwrap();
        shells.write(&id, "stty size\r").unwrap();
        let mut data = Vec::new();
        let end = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while std::time::Instant::now() < end {
            if let Ok(chunk) = rx.recv_timeout(std::time::Duration::from_millis(200)) {
                data.extend(chunk);
            }
            if String::from_utf8_lossy(&data).contains("37 99") {
                break;
            }
        }
        shells.write(&id, "exit\r").unwrap();
        let end = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while shells.0.lock().unwrap().contains_key(&id) && std::time::Instant::now() < end {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(!shells.0.lock().unwrap().contains_key(&id));
        let second = shells
            .start(Arc::new(Sink(mpsc::channel().0)), 80, 24)
            .unwrap();
        shells.close(&second);
        assert!(shells.write(&second, "").is_err());
        assert!(String::from_utf8_lossy(&data).contains("37 99"));
        assert!(shells.write(&id, "").is_err());
    }
}
