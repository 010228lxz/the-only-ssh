//! Event sink abstraction so the SSH worker (and the updater) can run without a Tauri app:
//! the application forwards events to the webview, integration tests collect them instead.
use serde::Serialize;
use std::sync::Arc;

pub trait EventSink: Send + Sync + 'static {
    fn emit_json(&self, event: &str, payload: serde_json::Value);
}

pub type Events = Arc<dyn EventSink>;

pub fn emit<T: Serialize>(events: &Events, event: &str, payload: &T) {
    if let Ok(value) = serde_json::to_value(payload) {
        events.emit_json(event, value);
    }
}
