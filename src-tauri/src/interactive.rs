//! A single-use reply channel per server challenge. Only the main window sees
//! the prompt. Nothing in this exchange is forwarded to the credential store.
use crate::{
    error::{AppError, AppResult, ErrorKind},
    events::Events,
    hosts::Host,
};
use serde_json::json;
use std::{
    collections::HashMap,
    net::{Shutdown, TcpStream},
    sync::{mpsc, LazyLock, Mutex},
    time::{Duration, Instant},
};

type Reply = Option<Vec<String>>;
static PENDING: LazyLock<Mutex<HashMap<String, mpsc::Sender<Reply>>>> =
    LazyLock::new(Default::default);

pub(crate) fn reply(id: &str, answers: Reply) -> AppResult<()> {
    let tx = PENDING
        .lock()
        .unwrap()
        .remove(id)
        .ok_or("This prompt has expired")?;
    tx.send(answers)
        .map_err(|_| "This prompt has expired".into())
}

#[tauri::command]
pub fn answer_challenge(window: tauri::Window, id: String, answers: Reply) -> AppResult<()> {
    if window.label() != "main" {
        return Err("Use the main window".into());
    }
    reply(&id, answers)
}

pub struct Exchange {
    pub events: Events,
    pub attempt: String,
}

struct Handler<'a> {
    exchange: &'a Exchange,
    host: &'a Host,
    socket: &'a TcpStream,
    error: Option<AppError>,
    rounds: u8,
    deadline: Instant,
}

impl Handler<'_> {
    fn ask(
        &mut self,
        name: &str,
        instructions: &str,
        prompts: &[ssh2::Prompt<'_>],
    ) -> AppResult<Vec<String>> {
        self.rounds += 1;
        if self.rounds > 12
            || prompts.len() > 12
            || instructions.len() + name.len() > 8192
            || prompts.iter().any(|p| p.text.len() > 2048)
        {
            return Err("The server sent too many authentication prompts or too much text".into());
        }
        if prompts.is_empty() && instructions.is_empty() {
            return Ok(vec![]);
        }
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::channel();
        PENDING.lock().unwrap().insert(id.clone(), tx);
        let fields = prompts
            .iter()
            .map(|p| json!({"label": p.text, "echo": p.echo}))
            .collect::<Vec<_>>();
        self.exchange.events.emit_json(
            "auth:prompt",
            json!({
                "attempt": self.exchange.attempt,
                "id": id,
                "host": self.host.host,
                "port": self.host.port,
                "username": self.host.username,
                "name": name,
                "instructions": instructions,
                "prompts": fields
            }),
        );
        let result = rx.recv_timeout(self.deadline.saturating_duration_since(Instant::now()));
        PENDING.lock().unwrap().remove(&id);
        let answers = result
            .map_err(|_| AppError::new(ErrorKind::Timeout, "Authentication prompt expired"))?
            .ok_or_else(|| AppError::new(ErrorKind::Cancelled, "Authentication cancelled"))?;
        if answers.len() != prompts.len()
            || answers.iter().any(|a| a.len() > 4096 || a.contains('\0'))
        {
            return Err("Invalid number or size of authentication responses".into());
        }
        Ok(answers)
    }
}

impl ssh2::KeyboardInteractivePrompt for Handler<'_> {
    fn prompt(
        &mut self,
        name: &str,
        instructions: &str,
        prompts: &[ssh2::Prompt<'_>],
    ) -> Vec<String> {
        if self.error.is_some() {
            return vec![];
        }
        match self.ask(name, instructions, prompts) {
            Ok(answers) => answers,
            Err(e) => {
                self.error = Some(e);
                let _ = self.socket.shutdown(Shutdown::Both);
                vec![]
            }
        }
    }
}

pub fn authenticate(
    session: &ssh2::Session,
    socket: &TcpStream,
    host: &Host,
    exchange: Option<&Exchange>,
) -> AppResult<()> {
    let exchange = exchange.ok_or_else(|| {
        AppError::new(
            ErrorKind::AuthFailed,
            "Reconnect manually to answer the server prompts",
        )
    })?;
    let mut handler = Handler {
        exchange,
        host,
        socket,
        error: None,
        rounds: 0,
        deadline: Instant::now() + Duration::from_secs(120),
    };
    session.set_timeout(125_000);
    let result = session.userauth_keyboard_interactive(&host.username, &mut handler);
    if let Some(e) = handler.error {
        return Err(e);
    }
    if result.is_err() || !session.authenticated() {
        return Err(AppError::new(ErrorKind::AuthFailed,"Keyboard-interactive authentication failed. Check your sign-in method and retry with a fresh code."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[derive(Default)]
    struct NoReply(Mutex<String>);
    impl crate::events::EventSink for NoReply {
        fn emit_json(&self, _: &str, payload: serde_json::Value) {
            *self.0.lock().unwrap() = payload["id"].as_str().unwrap().to_owned();
        }
    }

    #[test]
    fn expired_challenges_reject_late_responses() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let socket = TcpStream::connect(server.local_addr().unwrap()).unwrap();
        let host =
            serde_json::from_value(json!({"id":"a","host":"test","username":"test"})).unwrap();
        let events = Arc::new(NoReply::default());
        let exchange = Exchange {
            attempt: "expired".into(),
            events: events.clone(),
        };
        let mut handler = Handler {
            exchange: &exchange,
            host: &host,
            socket: &socket,
            error: None,
            rounds: 0,
            deadline: Instant::now(),
        };
        assert_eq!(
            handler.ask("", "Confirm", &[]).unwrap_err().kind,
            ErrorKind::Timeout
        );
        let id = events.0.lock().unwrap();
        assert!(!id.is_empty());
        assert!(reply(&id, Some(vec![])).is_err());
    }
}
