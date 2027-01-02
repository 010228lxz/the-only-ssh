#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod archives;
mod error;
mod events;
mod fsutil;
mod hosts;
mod interactive;
mod keys;
mod knownhosts;
mod local;
#[cfg(target_os = "macos")]
mod mac_menu;
mod migration;
mod monitor;
mod panes;
mod ssh;
mod sshconfig;
mod staging;
mod sync;
mod terminal_window;
mod updater;

use error::{AppError, AppResult, ErrorKind};
use events::Events;
use hosts::{Host, HostStore};
use knownhosts::KnownHosts;
use serde::Serialize;
use serde_json::{json, Value};
use ssh::{
    AcceptedKey, Cmd, ConflictPolicy, ConnectParams, ListResult, RemoteStat, SessionHandle,
    Timeouts,
};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;

/// Forwards worker and updater events to the webview.
impl events::EventSink for AppHandle {
    fn emit_json(&self, event: &str, payload: Value) {
        use tauri::Emitter;
        if matches!(event, "exec:stream" | "auth:prompt") {
            let _ = self.emit_to("main", event, payload);
        } else {
            let _ = self.emit(event, payload);
        }
    }
}

struct AppState {
    sessions: Mutex<HashMap<String, SessionHandle>>,
    hosts: HostStore,
    known: Arc<KnownHosts>,
    update: updater::UpdateState,
}

impl AppState {
    fn new() -> Self {
        let dir = hosts::config_dir();
        Self {
            sessions: Mutex::new(HashMap::new()),
            hosts: HostStore::new(dir.clone(), Arc::new(hosts::OsKeychain)),
            known: Arc::new(KnownHosts::new(&dir)),
            update: updater::UpdateState::default(),
        }
    }

    fn sessions(&self) -> std::sync::MutexGuard<'_, HashMap<String, SessionHandle>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn tx_for(state: &State<'_, AppState>, sid: &str) -> AppResult<std::sync::mpsc::Sender<Cmd>> {
    state
        .sessions()
        .get(sid)
        .map(|h| h.tx.clone())
        .ok_or_else(AppError::session_closed)
}

/// Sends a command that answers through a oneshot channel and waits for the answer.
async fn request<T>(
    state: &State<'_, AppState>,
    sid: &str,
    limit: Duration,
    make: impl FnOnce(oneshot::Sender<AppResult<T>>) -> Cmd,
) -> AppResult<T> {
    let tx = tx_for(state, sid)?;
    let (reply_tx, reply_rx) = oneshot::channel();
    tx.send(make(reply_tx))
        .map_err(|_| AppError::session_closed())?;
    match tokio::time::timeout(limit, reply_rx).await {
        Err(_) => Err(AppError::new(
            ErrorKind::Timeout,
            "The server did not answer in time",
        )),
        Ok(Err(_)) => Err(AppError::session_closed()),
        Ok(Ok(result)) => result,
    }
}

fn send(state: &State<'_, AppState>, sid: &str, cmd: Cmd) -> AppResult<()> {
    tx_for(state, sid)?
        .send(cmd)
        .map_err(|_| AppError::session_closed())
}

#[tauri::command]
async fn list_hosts(state: State<'_, AppState>) -> AppResult<Vec<Host>> {
    state.hosts.load()
}

#[tauri::command]
async fn read_ssh_config() -> AppResult<sshconfig::SshConfigResult> {
    Ok(sshconfig::read_ssh_config())
}

#[tauri::command]
async fn read_ssh_config_raw() -> AppResult<sshconfig::RawConfig> {
    sshconfig::read_raw()
}

/// Returns the path of the backup made before overwriting, if any.
#[tauri::command]
async fn write_ssh_config_raw(content: String) -> AppResult<Option<String>> {
    sshconfig::write_raw(&content)
}

#[tauri::command]
async fn transfer_cancel(state: State<'_, AppState>, task_id: String) -> AppResult<()> {
    let sessions = state.sessions();
    if sessions.is_empty() {
        return Err(AppError::new(
            ErrorKind::NotFound,
            "There is no active session",
        ));
    }
    // Broadcast to every session worker; the ones that do not own the task ignore it.
    for h in sessions.values() {
        let _ = h.tx.send(Cmd::Cancel {
            task_id: task_id.clone(),
        });
    }
    Ok(())
}

#[tauri::command]
async fn export_highlights(app: AppHandle, rules: Vec<Value>) -> AppResult<bool> {
    use tauri_plugin_dialog::DialogExt;
    let bytes = serde_json::to_vec_pretty(&rules).map_err(|_| "Invalid rules")?;
    if rules.len() > 32 || bytes.len() > 65536 {
        return Err("Highlight export exceeds the size limit".into());
    }
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name("highlights.json")
        .add_filter("JSON", &["json"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|_| "Invalid export path")?;
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    {
        return Err("Choose a .json file".into());
    }
    fsutil::atomic_write(&path, &bytes, Some(0o600))?;
    Ok(true)
}

/// Saves the host list entry. A password is deliberately not accepted here: it is stored in the
/// system credential store by `connect_host`, and only after the server has accepted it.
#[tauri::command]
async fn save_host(state: State<'_, AppState>, host: Host) -> AppResult<Host> {
    state.hosts.save(host, None)
}

#[tauri::command]
async fn delete_host(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.hosts.delete(&id)?;
    // Close the sessions of that host.
    let mut sessions = state.sessions();
    let sids: Vec<String> = sessions
        .iter()
        .filter(|(_, h)| h.host_id == id)
        .map(|(k, _)| k.clone())
        .collect();
    for sid in sids {
        if let Some(h) = sessions.remove(&sid) {
            h.close();
        }
    }
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn connect_host(
    window: tauri::Window,
    temporary: Option<Host>,
    attempt: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
    password: Option<String>,
    cols: u32,
    rows: u32,
    accept: Option<AcceptedKey>,
    accept_for: Option<String>,
    hop_passwords: Option<HashMap<String, String>>,
) -> AppResult<Value> {
    if window.label() != "main" {
        return Err("Connect from the main window".into());
    }
    let host = if let Some(mut h) = temporary {
        if !host_id.starts_with("@quick-")
            || h.id != host_id
            || h.host.trim().is_empty()
            || h.username.trim().is_empty()
            || h.port == 0
        {
            return Err("Invalid temporary connection".into());
        }
        h.save_password = false;
        h.auto_reconnect = false;
        h
    } else {
        state
            .hosts
            .get(&host_id)?
            .ok_or_else(|| AppError::new(ErrorKind::NotFound, "This host no longer exists"))?
    };
    host.validate_route()?;
    if attempt.is_none() && (host.auth == "interactive" || host.mfa) {
        return Err(AppError::new(
            ErrorKind::AuthFailed,
            "Reconnect manually for interactive verification",
        ));
    }
    let mut hops = Vec::new();
    let mut remember = Vec::new();
    for id in &host.jump_ids {
        let hop = state.hosts.get(id)?.ok_or_else(|| {
            AppError::other("A jump host was removed. Edit the connection route.")
        })?;
        if attempt.is_none() && (hop.auth == "interactive" || hop.mfa) {
            return Err(AppError::new(
                ErrorKind::AuthFailed,
                "Reconnect manually for jump host verification",
            ));
        }
        let supplied = hop_passwords
            .as_ref()
            .and_then(|values| values.get(id))
            .filter(|s| !s.is_empty())
            .cloned();
        if let Some(secret) = supplied.as_ref().filter(|_| hop.save_password) {
            remember.push((hop.clone(), secret.clone()))
        }
        let secret = match supplied {
            Some(value) => Some(value),
            None => state.hosts.secret(&hop)?,
        };
        hops.push((hop, secret));
    }
    let provided = password.filter(|p| !p.is_empty());
    let secret = match provided {
        Some(value) => {
            if host.save_password {
                remember.push((host.clone(), value.clone()));
            }
            Some(value)
        }
        None => state.hosts.secret(&host)?,
    };
    let events: Events = Arc::new(app);
    let known = state.known.clone();
    let params = ConnectParams {
        exchange: attempt.map(|attempt| interactive::Exchange {
            events: events.clone(),
            attempt,
        }),
        host: host.clone(),
        secret,
        cols,
        rows,
        accept,
        timeouts: Timeouts::default(),
    };
    let outcome = tokio::task::spawn_blocking(move || {
        if hops.is_empty() && accept_for.is_none() {
            ssh::connect(events, known, params)
        } else {
            ssh::connect_via(events, known, params, hops, accept_for)
        }
    })
    .await
    .map_err(|e| AppError::other(e.to_string()))??;
    // A password is only remembered once it has been accepted by the server.
    let mut warning = None;
    for (profile, secret) in remember {
        if state.hosts.remember_secret(&profile, &secret).is_err() {
            warning = Some("Connected, but some credentials could not be saved. Check the profile and system credential store.");
        }
    }
    state.sessions().insert(
        outcome.session_id.clone(),
        SessionHandle::new(outcome.tx, outcome.closer, host.id.clone()),
    );
    Ok(json!({
        "session_id": outcome.session_id,
        "title": host.name,
        "host_id": host.id,
        "latency_ms": outcome.latency_ms,
        "warning": warning,
    }))
}

#[tauri::command]
async fn term_write(
    local: State<'_, local::Shells>,
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> AppResult<()> {
    if local::owns(&session_id) {
        return local.write(&session_id, &data);
    }
    // Wait for actual queue admission. A timeout here could cause the caller to
    // retry a command that is still waiting to be picked up by the worker.
    let (reply, result) = oneshot::channel();
    send(
        &state,
        &session_id,
        Cmd::Input {
            data: data.into_bytes(),
            reply,
        },
    )?;
    result.await.map_err(|_| AppError::session_closed())?
}

#[tauri::command]
async fn term_resize(
    local: State<'_, local::Shells>,
    state: State<'_, AppState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> AppResult<()> {
    if local::owns(&session_id) {
        return local.resize(&session_id, cols, rows);
    }
    send(&state, &session_id, Cmd::Resize(cols, rows))
}

#[tauri::command]
async fn disconnect(
    local: State<'_, local::Shells>,
    state: State<'_, AppState>,
    session_id: String,
) -> AppResult<()> {
    if local::owns(&session_id) {
        local.close(&session_id);
        return Ok(());
    }
    let handle = state.sessions().remove(&session_id);
    if let Some(h) = handle {
        h.close();
    }
    Ok(())
}

#[tauri::command]
async fn monitor_start(state: State<'_, AppState>, session_id: String) -> AppResult<()> {
    send(&state, &session_id, Cmd::MonitorStart)
}

#[tauri::command]
async fn monitor_stop(state: State<'_, AppState>, session_id: String) -> AppResult<()> {
    send(&state, &session_id, Cmd::MonitorStop)
}

/// The worker bounds every request itself; this is only a backstop for the UI.
const SFTP_REPLY_LIMIT: Duration = Duration::from_secs(90);

#[tauri::command]
async fn tunnel(
    state: State<'_, AppState>,
    session_id: String,
    action: ssh::TunnelAction,
) -> AppResult<Value> {
    request(&state, &session_id, SFTP_REPLY_LIMIT, |reply| Cmd::Tunnel {
        action,
        reply,
    })
    .await
}

#[tauri::command]
async fn exec_stream(
    state: State<'_, AppState>,
    session_id: String,
    id: String,
    action: ssh::StreamAction,
) -> AppResult<()> {
    request(&state, &session_id, SFTP_REPLY_LIMIT, |reply| Cmd::Stream {
        id,
        action,
        reply,
    })
    .await
}

#[tauri::command]
async fn stop_stream(state: State<'_, AppState>, session_id: String, id: String) -> AppResult<()> {
    send(&state, &session_id, Cmd::StopStream { id })
}

#[tauri::command]
async fn admin(
    state: State<'_, AppState>,
    session_id: String,
    action: ssh::AdminAction,
) -> AppResult<Value> {
    request(&state, &session_id, SFTP_REPLY_LIMIT, |reply| Cmd::Admin {
        action,
        reply,
    })
    .await
}

#[tauri::command]
async fn file_action(
    state: State<'_, AppState>,
    session_id: String,
    action: ssh::FileAction,
) -> AppResult<Value> {
    request(&state, &session_id, SFTP_REPLY_LIMIT, |reply| Cmd::File {
        action,
        reply,
    })
    .await
}

#[tauri::command]
async fn sftp_list(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> AppResult<ListResult> {
    request(&state, &session_id, SFTP_REPLY_LIMIT, |reply| Cmd::List {
        path,
        reply,
    })
    .await
}

#[tauri::command]
async fn sftp_stat(
    state: State<'_, AppState>,
    session_id: String,
    paths: Vec<String>,
) -> AppResult<Vec<Option<RemoteStat>>> {
    request(&state, &session_id, SFTP_REPLY_LIMIT, |reply| Cmd::Stat {
        paths,
        reply,
    })
    .await
}

#[tauri::command]
async fn sftp_mkdir(state: State<'_, AppState>, session_id: String, path: String) -> AppResult<()> {
    request(&state, &session_id, SFTP_REPLY_LIMIT, |reply| Cmd::Mkdir {
        path,
        reply,
    })
    .await
}

#[tauri::command]
async fn sftp_remove(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    is_dir: bool,
) -> AppResult<()> {
    request(&state, &session_id, SFTP_REPLY_LIMIT, |reply| Cmd::Remove {
        path,
        is_dir,
        reply,
    })
    .await
}

#[tauri::command]
async fn sftp_download(
    state: State<'_, AppState>,
    session_id: String,
    remote: String,
    local: String,
    policy: Option<ConflictPolicy>,
    scratch: State<'_, staging::Scratch>,
) -> AppResult<String> {
    let task_id = uuid::Uuid::new_v4().to_string();
    send(
        &state,
        &session_id,
        Cmd::Download {
            stage: scratch.input_stage(&local),
            remote,
            local,
            task_id: task_id.clone(),
            policy: policy.unwrap_or_default(),
        },
    )?;
    Ok(task_id)
}

#[tauri::command]
async fn sftp_relay(
    state: State<'_, AppState>,
    source_id: String,
    session_id: String,
    file: ssh::RelayFile,
    remote: String,
    policy: ConflictPolicy,
) -> AppResult<String> {
    if source_id == session_id
        || !matches!(
            policy,
            ConflictPolicy::Strict | ConflictPolicy::Overwrite | ConflictPolicy::Skip
        )
    {
        return Err("Choose two connected servers and a copy policy".into());
    }
    let source = tx_for(&state, &source_id)?;
    let task_id = uuid::Uuid::new_v4().to_string();
    send(
        &state,
        &session_id,
        Cmd::Relay {
            source,
            file,
            remote,
            task_id: task_id.clone(),
            policy,
        },
    )?;
    Ok(task_id)
}

#[tauri::command]
async fn sftp_upload(
    state: State<'_, AppState>,
    session_id: String,
    local: String,
    remote: String,
    policy: Option<ConflictPolicy>,
    scratch: State<'_, staging::Scratch>,
) -> AppResult<String> {
    if policy == Some(ConflictPolicy::Resume) {
        return Err("Only downloads can be resumed".into());
    }
    let task_id = uuid::Uuid::new_v4().to_string();
    send(
        &state,
        &session_id,
        Cmd::Upload {
            stage: scratch.input_stage(&local),
            local,
            remote,
            task_id: task_id.clone(),
            policy: policy.unwrap_or_default(),
        },
    )?;
    Ok(task_id)
}

#[derive(Serialize)]
struct LocalPathInfo {
    path: String,
    exists: bool,
    is_dir: bool,
}

/// Joins `dir` and `name` with the platform's path rules and reports whether the result already
/// exists. `name` comes from a remote listing, so it must be a single, safe path component.
#[tauri::command]
async fn local_path_info(dir: String, name: String) -> AppResult<LocalPathInfo> {
    if let Err(why) = ssh::check_local_component(&name) {
        return Err(AppError::new(
            ErrorKind::InvalidInput,
            format!("\"{name}\" cannot be used as a local file name ({why})"),
        ));
    }
    let path = Path::new(&dir).join(&name);
    let meta = std::fs::symlink_metadata(&path).ok();
    Ok(LocalPathInfo {
        path: path.to_string_lossy().to_string(),
        exists: meta.is_some(),
        is_dir: path.is_dir(),
    })
}

#[tauri::command]
async fn check_update(state: State<'_, AppState>) -> AppResult<updater::UpdateInfo> {
    updater::check(&state.update).await
}

#[tauri::command]
async fn download_update(
    app: AppHandle,
    state: State<'_, AppState>,
    dir: Option<String>,
) -> AppResult<updater::DownloadedInfo> {
    let events: Events = Arc::new(app);
    updater::download(&state.update, events, dir).await
}

#[tauri::command]
async fn install_update(
    app: AppHandle,
    state: State<'_, AppState>,
    dir: Option<String>,
) -> AppResult<()> {
    let outcome = updater::install(&state.update, dir)?;
    if outcome.exit_app {
        app.exit(0);
    }
    Ok(())
}

#[tauri::command]
async fn open_release_page(state: State<'_, AppState>) -> AppResult<()> {
    updater::open_release_page(&state.update)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .on_window_event(terminal_window::lifecycle)
        .manage(AppState::new())
        .manage(local::Shells::default())
        .manage(staging::Scratch::default())
        .setup(|app| {
            #[cfg(windows)]
            {
                if let Some(win) = app.get_webview_window("main") {
                    // Prefer acrylic; fall back to Tabbed (Mica Alt) where it is unsupported
                    // (Windows 11 22H2+), and to the CSS backdrop if neither works.
                    let color = Some((246u8, 246u8, 248u8, 150u8));
                    if window_vibrancy::apply_acrylic(&win, color).is_err() {
                        let _ = window_vibrancy::apply_tabbed(&win, Some(false));
                    }
                }
            }
            #[cfg(target_os = "macos")]
            {
                mac_menu::install(app)?;
                if let Some(win) = app.get_webview_window("main") {
                    let _ = window_vibrancy::apply_vibrancy(
                        &win,
                        window_vibrancy::NSVisualEffectMaterial::UnderWindowBackground,
                        None,
                        Some(10.0),
                    );
                }
            }
            #[cfg(not(any(windows, target_os = "macos")))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "macos")]
            mac_menu::set_font_menu_shortcuts,
            #[cfg(target_os = "macos")]
            mac_menu::update_session_menu,
            terminal_window::terminal_window,
            local::open_local,
            sync::sync_file,
            migration::prepare_storage,
            list_hosts,
            keys::managed_keys,
            read_ssh_config,
            read_ssh_config_raw,
            write_ssh_config_raw,
            transfer_cancel,
            save_host,
            export_highlights,
            delete_host,
            connect_host,
            interactive::answer_challenge,
            term_write,
            term_resize,
            disconnect,
            tunnel,
            admin,
            exec_stream,
            stop_stream,
            file_action,
            staging::local_files,
            sftp_list,
            sftp_stat,
            sftp_mkdir,
            sftp_remove,
            sftp_download,
            sftp_relay,
            sftp_upload,
            local_path_info,
            panes::local_pane,
            monitor_start,
            monitor_stop,
            check_update,
            download_update,
            install_update,
            open_release_page,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
