use crate::error::{AppError, AppResult};
use tauri::{
    menu::{MenuItem, PredefinedMenuItem, Submenu},
    App, Emitter, Manager, State,
};

const FONT_ACTIONS: [(&str, &str, i8); 3] = [
    ("font-increase", "Increase Font Size", 1),
    ("font-decrease", "Decrease Font Size", -1),
    ("font-reset", "Restore Default Font Size", 0),
];

pub struct FontMenu(Vec<MenuItem<tauri::Wry>>);

pub fn install(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    // Extend the standard menu so native editing, fullscreen and window actions stay intact.
    let menu = app.menu().ok_or("Missing macOS menu")?;
    let items = menu.items()?;
    let view = match items
        .iter()
        .filter_map(|item| item.as_submenu())
        .find(|sub| sub.text().as_deref().is_ok_and(|title| title == "View"))
    {
        Some(view) => {
            view.append(&PredefinedMenuItem::separator(app)?)?;
            view.clone()
        }
        None => {
            let view = Submenu::new(app, "View", true)?;
            menu.append(&view)?;
            view
        }
    };

    let mut commands = Vec::new();
    for (id, title, _) in FONT_ACTIONS {
        let item = MenuItem::with_id(app, id, title, true, None::<&str>)?;
        view.append(&item)?;
        commands.push(item);
    }
    app.manage(FontMenu(commands));
    app.on_menu_event(|app, event| {
        if let Some((_, _, delta)) = FONT_ACTIONS.iter().find(|(id, _, _)| event.id() == id) {
            let _ = app.emit("terminal:font-size", *delta);
        }
    });
    Ok(())
}

// Keep keyboard dispatch in the webview. AppKit accelerators would consume a
// key combination before the shortcut recorder could see it.
#[tauri::command]
pub fn set_font_menu_shortcuts(menu: State<'_, FontMenu>, shortcuts: [String; 3]) -> AppResult<()> {
    for ((item, (_, title, _)), shortcut) in menu.0.iter().zip(FONT_ACTIONS).zip(shortcuts) {
        item.set_text(label(title, &shortcut))
            .map_err(|e| AppError::other(e.to_string()))?;
    }
    Ok(())
}

fn label(title: &str, shortcut: &str) -> String {
    if shortcut.is_empty() || shortcut.len() > 48 || shortcut.chars().any(char::is_control) {
        return title.to_owned();
    }
    format!("{title} {}", shortcut.replace('&', "&&"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_shortcut_is_a_single_optional_hint() {
        let title = "Increase Font Size";
        assert_eq!(label(title, "⌘+"), "Increase Font Size ⌘+");
        assert_eq!(label(title, ""), title);
        assert_eq!(label(title, "⌘+\nQuit"), title);
        assert_eq!(label(title, &"x".repeat(49)), title);
    }
}
