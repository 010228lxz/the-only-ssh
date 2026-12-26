//! Detached terminals are views of existing sessions. The main window owns
//! their lifetime, credentials, and the decision to close a shell.
use crate::error::{AppError, AppResult};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

fn valid_label(label: &str) -> bool {
    label
        .strip_prefix("terminal-")
        .is_some_and(|suffix| suffix.len() == 32 && suffix.bytes().all(|ch| ch.is_ascii_hexdigit()))
}

pub fn lifecycle(window: &tauri::Window, event: &WindowEvent) {
    if !matches!(event, WindowEvent::Destroyed) {
        return;
    }
    if window.label() == "main" {
        for (label, child) in window.app_handle().webview_windows() {
            if valid_label(&label) {
                let _ = child.destroy();
            }
        }
    } else if valid_label(window.label()) {
        let _ = window
            .app_handle()
            .emit_to("main", "terminal:returned", window.label());
    }
}

#[tauri::command]
pub async fn terminal_window(
    window: WebviewWindow,
    label: String,
    action: String,
    near_pointer: bool,
) -> AppResult<()> {
    if window.label() != "main" || !valid_label(&label) {
        return Err(AppError::other("Invalid terminal window"));
    }
    let app = window.app_handle();
    let failure = |e: tauri::Error| AppError::other(e.to_string());
    if action == "close" || action == "focus" {
        if let Some(child) = app.get_webview_window(&label) {
            if action == "close" {
                return child.destroy().map_err(failure);
            }
            let _ = child.unminimize();
            return child.set_focus().map_err(failure);
        }
        return Ok(());
    }
    if action != "open" {
        return Err(AppError::other("Unknown window action"));
    }
    let child = WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .title("Terminal — The Only SSH")
        .inner_size(900.0, 600.0)
        .min_inner_size(480.0, 300.0)
        .transparent(true)
        .visible(false)
        .build()
        .map_err(failure)?;
    #[cfg(target_os = "macos")]
    let _ = window_vibrancy::apply_vibrancy(
        &child,
        window_vibrancy::NSVisualEffectMaterial::UnderWindowBackground,
        None,
        None,
    );
    #[cfg(windows)]
    let _ = window_vibrancy::apply_acrylic(&child, Some((32, 36, 42, 140)));
    if near_pointer {
        place_at_pointer(&child);
    }
    if let Err(e) = child.show() {
        let _ = child.destroy();
        return Err(failure(e));
    }
    let _ = child.set_focus();
    Ok(())
}

fn place_at_pointer(child: &WebviewWindow) {
    let Ok(pos) = child.cursor_position() else {
        return;
    };
    let Ok(Some(screen)) = child.monitor_from_point(pos.x, pos.y) else {
        return;
    };
    let Ok(size) = child.outer_size() else { return };
    let area = screen.work_area();
    let left = area.position.x;
    let top = area.position.y;
    let x = (pos.x as i32 - size.width as i32 / 2).clamp(
        left,
        left + area.size.width.saturating_sub(size.width) as i32,
    );
    let y = (pos.y as i32 - 32).clamp(
        top,
        top + area.size.height.saturating_sub(size.height) as i32,
    );
    let _ = child.set_position(tauri::PhysicalPosition::new(x, y));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_terminal_labels_are_addressable() {
        assert!(valid_label("terminal-0123456789abcdef0123456789abcdef"));
        for other in [
            "main",
            "terminal-",
            "terminal-*",
            "terminal-0123456789abcdef0123456789abcde/",
        ] {
            assert!(!valid_label(other));
        }
    }
}
