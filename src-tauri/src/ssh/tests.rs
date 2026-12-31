//! Integration tests against a real `sshd` started on a loopback port. Every test starts its own
//! server and skips itself (with a message) when `sshd` or `ssh-keygen` are not installed, so the
//! suite also passes on machines without OpenSSH (for example Windows runners).
use super::*;
use crate::error::{AppError, ErrorKind};
use crate::events::{EventSink, Events};
use crate::hosts::Host;
use crate::knownhosts::{HostKey, KnownHosts};
use base64::Engine;
use serde_json::Value;
use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Condvar;

type Log = [(String, Value)];

// ---- Event collection ----

#[derive(Default)]
struct Collector {
    log: Mutex<Vec<(String, Value)>>,
    changed: Condvar,
}

impl EventSink for Collector {
    fn emit_json(&self, event: &str, payload: Value) {
        self.log.lock().unwrap().push((event.to_string(), payload));
        self.changed.notify_all();
    }
}

fn terminal_text_of(log: &Log, sid: &str) -> String {
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut bytes = Vec::new();
    for (name, p) in log {
        if name == "term:data" && p["session_id"] == sid {
            bytes.extend(b64.decode(p["data"].as_str().unwrap()).unwrap());
        }
    }
    String::from_utf8_lossy(&bytes).to_string()
}

fn final_progress_of(log: &Log, task: &str) -> Option<Value> {
    log.iter()
        .find(|(n, p)| n == "transfer:progress" && p["task_id"] == task && p["done"] == true)
        .map(|(_, p)| p.clone())
}

fn transferred_some(log: &Log, task: &str) -> bool {
    log.iter().any(|(n, p)| {
        n == "transfer:progress"
            && p["task_id"] == task
            && p["transferred"].as_u64().unwrap_or(0) > 0
    })
}

impl Collector {
    /// Waits until `pred` holds for the events collected so far. The predicate must not call
    /// other `Collector` methods (they take the same lock).
    fn wait_until(&self, limit: Duration, mut pred: impl FnMut(&Log) -> bool) -> bool {
        let deadline = Instant::now() + limit;
        let mut guard = self.log.lock().unwrap();
        loop {
            if pred(&guard) {
                return true;
            }
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            guard = self.changed.wait_timeout(guard, deadline - now).unwrap().0;
        }
    }

    fn closed(&self) -> Option<Value> {
        self.log
            .lock()
            .unwrap()
            .iter()
            .find(|(n, _)| n == "term:closed")
            .map(|(_, p)| p.clone())
    }

    fn has_closed(&self, limit: Duration) -> bool {
        self.wait_until(limit, |log| log.iter().any(|(n, _)| n == "term:closed"))
    }
}

// ---- A throw-away sshd ----

struct ServerOptions {
    deny_setstat: bool,
    fixture: bool,
    host_keys: Vec<&'static str>,
    listen: &'static str,
}

impl Default for ServerOptions {
    fn default() -> Self {
        Self {
            deny_setstat: false,
            fixture: false,
            host_keys: vec!["ed25519"],
            listen: "127.0.0.1",
        }
    }
}

struct TestSshd {
    dir: tempfile::TempDir,
    port: u16,
    child: Child,
    listen: &'static str,
}

fn run_ok(cmd: &mut Command) -> bool {
    cmd.stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn children_of(parent: u32) -> Vec<u32> {
    let out = Command::new("pgrep")
        .args(["-P", &parent.to_string()])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| l.trim().parse::<u32>().ok())
        .collect()
}

/// Whether the process has a controlling terminal (`ps` shows `?` or `??` for none).
fn has_terminal(pid: u32) -> bool {
    let out = Command::new("ps")
        .args(["-o", "tty=", "-p", &pid.to_string()])
        .output()
        .unwrap();
    let tty = String::from_utf8_lossy(&out.stdout).trim().to_string();
    !tty.is_empty() && !tty.starts_with('?')
}

fn keygen(path: &Path, kind: &str, passphrase: &str) -> bool {
    let mut cmd = Command::new("ssh-keygen");
    cmd.args(["-q", "-t", kind, "-N", passphrase, "-f"])
        .arg(path);
    match kind {
        "rsa" => {
            cmd.args(["-b", "2048"]);
        }
        "ecdsa" => {
            cmd.args(["-b", "256"]);
        }
        _ => {}
    }
    run_ok(&mut cmd)
}

impl TestSshd {
    fn start(opts: ServerOptions) -> Option<TestSshd> {
        let sshd_bin = ["/usr/sbin/sshd", "/usr/local/sbin/sshd", "/usr/bin/sshd"]
            .iter()
            .map(PathBuf::from)
            .find(|p| p.exists())?;
        let dir = tempfile::tempdir().ok()?;
        let d = dir.path().canonicalize().ok()?;
        for kind in &opts.host_keys {
            if !keygen(&d.join(format!("host_{kind}")), kind, "") {
                return None;
            }
        }
        if !keygen(&d.join("client_ed25519"), "ed25519", "") {
            return None;
        }
        fs::copy(d.join("client_ed25519.pub"), d.join("authorized_keys")).ok()?;
        let port = {
            let l = TcpListener::bind((opts.listen, 0)).ok()?;
            l.local_addr().ok()?.port()
        };
        let host_keys: String = opts
            .host_keys
            .iter()
            .map(|k| format!("HostKey {}\n", d.join(format!("host_{k}")).display()))
            .collect();
        let config = format!(
            "Port {port}\nListenAddress {}\n{host_keys}PidFile {pid}\nAuthorizedKeysFile {auth}\n\
             PasswordAuthentication no\nKbdInteractiveAuthentication no\nPubkeyAuthentication yes\n\
             UsePAM no\nStrictModes no\nPrintMotd no\nSubsystem sftp internal-sftp{restrictions}\nLogLevel ERROR\n",
            opts.listen,
            restrictions = if opts.deny_setstat { " -P setstat" } else { "" },
            pid = d.join("sshd.pid").display(),
            auth = d.join("authorized_keys").display(),
        );
        let config = if opts.fixture {
            let script = d.join("fixture.sh");
            fs::write(
                &script,
                r#"case "$SSH_ORIGINAL_COMMAND" in
  "docker ps "*) printf '0123456789ab\tatlas\tatlas:latest\tUp 2 hours\n';;
  "systemctl --no-ask-password restart atlas.service") printf 'restarted\n';;
  "journalctl "*) printf 'journal unavailable\n' >&2; exit 1;;
  "exec tmux new-session -A -s work") printf 'attached to work\n'; cat;;
  "") cat;;
  *) exit 2;;
esac
"#,
            )
            .ok()?;
            format!("{config}ForceCommand /bin/sh '{}'\n", script.display())
        } else {
            config
        };
        fs::write(d.join("sshd_config"), config).ok()?;
        let log = fs::File::create(d.join("sshd.log")).ok()?;
        let child = Command::new(&sshd_bin)
            .args(["-D", "-e", "-f"])
            .arg(d.join("sshd_config"))
            .stdout(Stdio::null())
            .stderr(log)
            .spawn()
            .ok()?;
        let server = TestSshd {
            dir,
            port,
            child,
            listen: opts.listen,
        };
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if std::net::TcpStream::connect((opts.listen, port)).is_ok() {
                return Some(server);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        None
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().canonicalize().unwrap().join(name)
    }

    /// Generates another client key and (optionally) authorises it.
    fn client_key(&self, name: &str, kind: &str, passphrase: &str, authorize: bool) -> PathBuf {
        let key = self.path(name);
        assert!(keygen(&key, kind, passphrase), "ssh-keygen {kind} failed");
        if authorize {
            let mut auth = fs::read_to_string(self.path("authorized_keys")).unwrap();
            auth.push_str(&fs::read_to_string(self.path(&format!("{name}.pub"))).unwrap());
            fs::write(self.path("authorized_keys"), auth).unwrap();
        }
        key
    }

    fn host(&self) -> Host {
        self.host_for(&self.path("client_ed25519"))
    }

    fn host_for(&self, key: &Path) -> Host {
        Host {
            id: "test-host".into(),
            name: "test".into(),
            group: "Default".into(),
            host: self.listen.into(),
            port: self.port,
            username: std::env::var("USER").unwrap_or_else(|_| "root".into()),
            auth: "key".into(),
            agent_socket: None,
            key_path: Some(key.to_string_lossy().to_string()),
            save_password: false,
            jump_ids: vec![],
            auto_reconnect: false,
            mfa: false,
            production: false,
            tmux: None,
        }
    }

    /// `SHA256:...` of a host key as printed by `ssh-keygen -l`.
    fn host_key_fingerprint(&self, kind: &str) -> String {
        let out = Command::new("ssh-keygen")
            .args(["-l", "-E", "sha256", "-f"])
            .arg(self.path(&format!("host_{kind}.pub")))
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout)
            .split_whitespace()
            .nth(1)
            .unwrap()
            .to_string()
    }

    /// Records this server's real key so that connections do not stop at the confirmation.
    fn trust(&self, known: &KnownHosts, host: &Host, kind: &str) {
        let key_type = match kind {
            "ed25519" => "ssh-ed25519",
            "rsa" => "ssh-rsa",
            _ => "ecdsa-sha2-nistp256",
        };
        known
            .record(
                &host.host,
                host.port,
                &HostKey {
                    key_type: key_type.into(),
                    fingerprint: self.host_key_fingerprint(kind),
                },
            )
            .unwrap();
    }

    /// The processes that serve connections: all descendants of the listening sshd (depending on
    /// the OpenSSH version the network socket is held by a different one of them).
    fn server_pids(&self) -> Vec<u32> {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let mut all = Vec::new();
            let mut frontier = vec![self.child.id()];
            while let Some(parent) = frontier.pop() {
                for pid in children_of(parent) {
                    all.push(pid);
                    frontier.push(pid);
                }
            }
            if !all.is_empty() || Instant::now() >= deadline {
                return all;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// The processes that serve an SFTP subsystem: descendants of a connection process that have
    /// no controlling terminal (the shell of the terminal channel has one).
    fn sftp_server_pids(&self) -> Vec<u32> {
        let mut found = Vec::new();
        let mut frontier: Vec<u32> = self.server_pids();
        frontier.retain(|pid| children_of(*pid).iter().any(|c| has_terminal(*c)));
        for connection in frontier {
            for child in children_of(connection) {
                if !has_terminal(child) {
                    found.push(child);
                }
            }
        }
        found
    }

    fn connect(
        &self,
        known: &Arc<KnownHosts>,
        host: &Host,
        secret: Option<&str>,
        accept: Option<AcceptedKey>,
        timeouts: Timeouts,
    ) -> AppResult<Client> {
        connect_client(known, host, secret, accept, timeouts)
    }

    /// Connects with default timeouts to a server whose key is already trusted.
    fn quick(&self, known: &Arc<KnownHosts>) -> Client {
        self.connect(known, &self.host(), None, None, Timeouts::default())
            .unwrap()
    }
}

impl Drop for TestSshd {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn connect_client(
    known: &Arc<KnownHosts>,
    host: &Host,
    secret: Option<&str>,
    accept: Option<AcceptedKey>,
    timeouts: Timeouts,
) -> AppResult<Client> {
    let events = Arc::new(Collector::default());
    let sink: Events = events.clone();
    let outcome = connect(
        sink,
        known.clone(),
        ConnectParams {
            exchange: None,
            host: host.clone(),
            secret: secret.map(String::from),
            cols: 100,
            rows: 30,
            accept,
            timeouts,
        },
    )?;
    Ok(Client {
        events,
        sid: outcome.session_id,
        handle: SessionHandle::new(outcome.tx, outcome.closer.clone(), host.id.clone()),
        closer: outcome.closer,
    })
}

macro_rules! sshd_or_skip {
    ($opts:expr) => {
        match TestSshd::start($opts) {
            Some(s) => s,
            None => {
                eprintln!("skipping: sshd or ssh-keygen is not available here");
                return;
            }
        }
    };
}

fn trusted_known(sshd: &TestSshd) -> (tempfile::TempDir, Arc<KnownHosts>) {
    let dir = tempfile::tempdir().unwrap();
    let known = Arc::new(KnownHosts::new(dir.path()));
    sshd.trust(&known, &sshd.host(), "ed25519");
    (dir, known)
}

// ---- A connected session ----

struct Client {
    events: Arc<Collector>,
    sid: String,
    handle: SessionHandle,
    closer: Closer,
}

impl Client {
    fn tx(&self) -> &Sender<Cmd> {
        &self.handle.tx
    }

    fn input(&self, text: &str) {
        self.ask(|reply| Cmd::Input {
            data: text.as_bytes().to_vec(),
            reply,
        })
        .unwrap();
    }

    fn terminal_contains(&self, needle: &str, limit: Duration) -> bool {
        let sid = self.sid.clone();
        self.events
            .wait_until(limit, |log| terminal_text_of(log, &sid).contains(needle))
    }

    fn ask<T>(&self, make: impl FnOnce(oneshot::Sender<AppResult<T>>) -> Cmd) -> AppResult<T> {
        let (tx, rx) = oneshot::channel();
        self.tx()
            .send(make(tx))
            .map_err(|_| AppError::session_closed())?;
        rx.blocking_recv().map_err(|_| AppError::session_closed())?
    }

    fn list(&self, path: &Path) -> AppResult<ListResult> {
        let path = path.to_string_lossy().to_string();
        self.ask(|reply| Cmd::List { path, reply })
    }

    fn stat(&self, paths: &[&Path]) -> AppResult<Vec<Option<RemoteStat>>> {
        let paths = paths
            .iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        self.ask(|reply| Cmd::Stat { paths, reply })
    }

    fn upload(&self, local: &Path, remote: &Path, policy: ConflictPolicy) -> String {
        let task_id = uuid::Uuid::new_v4().to_string();
        self.tx()
            .send(Cmd::Upload {
                local: local.to_string_lossy().to_string(),
                remote: remote.to_string_lossy().to_string(),
                task_id: task_id.clone(),
                stage: None,
                policy,
            })
            .unwrap();
        task_id
    }

    fn download(&self, remote: &Path, local: &Path, policy: ConflictPolicy) -> String {
        let task_id = uuid::Uuid::new_v4().to_string();
        self.tx()
            .send(Cmd::Download {
                remote: remote.to_string_lossy().to_string(),
                local: local.to_string_lossy().to_string(),
                task_id: task_id.clone(),
                stage: None,
                policy,
            })
            .unwrap();
        task_id
    }

    fn cancel(&self, task: &str) {
        self.tx()
            .send(Cmd::Cancel {
                task_id: task.to_string(),
            })
            .unwrap();
    }

    /// The final progress event of a transfer.
    fn finish(&self, task: &str) -> Value {
        let ok = self.events.wait_until(Duration::from_secs(60), |log| {
            final_progress_of(log, task).is_some()
        });
        assert!(ok, "transfer {task} did not finish");
        let log = self.events.log.lock().unwrap();
        final_progress_of(&log, task).unwrap()
    }

    fn started(&self, task: &str) -> bool {
        self.events
            .wait_until(Duration::from_secs(20), |log| transferred_some(log, task))
    }

    fn wait_finished(&self) {
        let deadline = Instant::now() + Duration::from_secs(15);
        while !self.closer.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(self.closer.is_finished(), "the worker did not finish");
    }

    fn close_and_wait(&self) {
        self.handle.close();
        self.wait_finished();
    }
}

fn names(list: &ListResult) -> Vec<String> {
    list.entries.iter().map(|e| e.name.clone()).collect()
}

fn leftovers(dir: &Path) -> Vec<String> {
    fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .filter(|n| n.starts_with(".the-only-ssh-"))
        .collect()
}

fn mkfifo(path: &Path) {
    assert!(run_ok(Command::new("mkfifo").arg(path)), "mkfifo failed");
}

fn signal(sig: &str, pids: &[u32]) {
    for pid in pids {
        let _ = run_ok(Command::new("kill").args([sig, &pid.to_string()]));
    }
}

fn work_dir() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    (dir, root)
}

fn sparse_file(path: &Path, bytes: u64) {
    fs::File::create(path).unwrap().set_len(bytes).unwrap();
}

fn slow(ms: u64) -> Timeouts {
    Timeouts {
        chunk_delay: Duration::from_millis(ms),
        ..Timeouts::default()
    }
}

// ---- Host keys ----

#[test]
fn host_key_confirmation_flow_with_openssh_compatible_fingerprints() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let known_dir = tempfile::tempdir().unwrap();
    let known = Arc::new(KnownHosts::new(known_dir.path()));
    let host = sshd.host();
    let t = Timeouts::default();

    let err = sshd.connect(&known, &host, None, None, t).err().unwrap();
    assert_eq!(err.kind, ErrorKind::HostKeyUnknown);
    let details = err.details.unwrap();
    assert_eq!(details["key_type"], "ssh-ed25519");
    assert_eq!(details["port"], sshd.port);
    let fingerprint = details["fingerprint"].as_str().unwrap().to_string();
    assert_eq!(fingerprint, sshd.host_key_fingerprint("ed25519"));

    // A confirmation for some other key is not honoured.
    let wrong = AcceptedKey {
        fingerprint: "SHA256:wrong".into(),
        replace: true,
    };
    let err = sshd
        .connect(&known, &host, None, Some(wrong), t)
        .err()
        .unwrap();
    assert_eq!(err.kind, ErrorKind::HostKeyUnknown);

    let accept = AcceptedKey {
        fingerprint: fingerprint.clone(),
        replace: false,
    };
    sshd.connect(&known, &host, None, Some(accept), t)
        .unwrap()
        .close_and_wait();

    // Remembered now: no confirmation needed any more.
    sshd.connect(&known, &host, None, None, t)
        .unwrap()
        .close_and_wait();
    let stored = known.lookup(&host.host, host.port).unwrap();
    assert_eq!(stored.fingerprint, fingerprint);
    assert_eq!(stored.key_type.as_deref(), Some("ssh-ed25519"));
}

#[test]
fn changed_host_key_is_refused_until_the_user_chooses_to_replace_it() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let known_dir = tempfile::tempdir().unwrap();
    let known = Arc::new(KnownHosts::new(known_dir.path()));
    let host = sshd.host();
    let t = Timeouts::default();
    let old = "SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    known
        .record(
            &host.host,
            host.port,
            &HostKey {
                key_type: "ssh-ed25519".into(),
                fingerprint: old.into(),
            },
        )
        .unwrap();
    let real = sshd.host_key_fingerprint("ed25519");

    let err = sshd.connect(&known, &host, None, None, t).err().unwrap();
    assert_eq!(err.kind, ErrorKind::HostKeyChanged);
    let d = err.details.unwrap();
    assert_eq!(d["fingerprint"], real);
    assert_eq!(d["known_fingerprint"], old);
    assert_eq!(d["known_key_type"], "ssh-ed25519");

    // Confirming the new fingerprint is not enough: replacing must be explicit.
    let accept = AcceptedKey {
        fingerprint: real.clone(),
        replace: false,
    };
    let err = sshd
        .connect(&known, &host, None, Some(accept), t)
        .err()
        .unwrap();
    assert_eq!(err.kind, ErrorKind::HostKeyChanged);

    let replace = AcceptedKey {
        fingerprint: real.clone(),
        replace: true,
    };
    sshd.connect(&known, &host, None, Some(replace), t)
        .unwrap()
        .close_and_wait();
    assert_eq!(
        known.lookup(&host.host, host.port).unwrap().fingerprint,
        real
    );
    sshd.connect(&known, &host, None, None, t)
        .unwrap()
        .close_and_wait();
}

fn hex_of(fingerprint: &str) -> String {
    let b64 = fingerprint.strip_prefix("SHA256:").unwrap();
    base64::engine::general_purpose::STANDARD_NO_PAD
        .decode(b64)
        .unwrap()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[test]
fn legacy_known_hosts_entries_survive_a_change_of_negotiated_key_type() {
    // Releases up to v0.4.6 stored only a hex SHA-256 without the key type. Windows builds
    // negotiated RSA (WinCNG has no ed25519); with OpenSSL the server's ed25519 key is preferred.
    let sshd = sshd_or_skip!(ServerOptions {
        host_keys: vec!["ed25519", "rsa"],
        ..ServerOptions::default()
    });
    let host = sshd.host();
    let t = Timeouts::default();
    let write_legacy = |dir: &Path, hex: &str| {
        fs::write(
            dir.join("known_hosts.json"),
            format!(r#"{{ "{}:{}": "{hex}" }}"#, host.host, host.port),
        )
        .unwrap();
    };

    // Recorded RSA key: found by probing; the record is upgraded and pinned to RSA afterwards.
    let dir = tempfile::tempdir().unwrap();
    write_legacy(dir.path(), &hex_of(&sshd.host_key_fingerprint("rsa")));
    let known = Arc::new(KnownHosts::new(dir.path()));
    sshd.connect(&known, &host, None, None, t)
        .unwrap()
        .close_and_wait();
    let stored = known.lookup(&host.host, host.port).unwrap();
    assert_eq!(stored.key_type.as_deref(), Some("ssh-rsa"));
    assert_eq!(stored.fingerprint, sshd.host_key_fingerprint("rsa"));
    sshd.connect(&known, &host, None, None, t)
        .unwrap()
        .close_and_wait();

    // Recorded ed25519 key: matches directly and gains its key type.
    let dir = tempfile::tempdir().unwrap();
    write_legacy(dir.path(), &hex_of(&sshd.host_key_fingerprint("ed25519")));
    let known = Arc::new(KnownHosts::new(dir.path()));
    sshd.connect(&known, &host, None, None, t)
        .unwrap()
        .close_and_wait();
    assert_eq!(
        known
            .lookup(&host.host, host.port)
            .unwrap()
            .key_type
            .as_deref(),
        Some("ssh-ed25519")
    );

    // A fingerprint that matches no key of the server is a real change.
    let dir = tempfile::tempdir().unwrap();
    write_legacy(dir.path(), &"ab".repeat(32));
    let known = Arc::new(KnownHosts::new(dir.path()));
    let err = sshd.connect(&known, &host, None, None, t).err().unwrap();
    assert_eq!(err.kind, ErrorKind::HostKeyChanged);
    assert_eq!(err.details.unwrap()["known_key_type"], Value::Null);
}

// ---- Authentication ----

#[test]
fn modern_user_keys_and_structured_authentication_errors() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let t = Timeouts::default();

    for (name, kind) in [("k_ed", "ed25519"), ("k_ecdsa", "ecdsa"), ("k_rsa", "rsa")] {
        let key = sshd.client_key(name, kind, "", true);
        sshd.connect(&known, &sshd.host_for(&key), None, None, t)
            .unwrap_or_else(|e| panic!("{kind} key failed: {e}"))
            .close_and_wait();
    }

    // Encrypted key: the passphrase is needed.
    let key = sshd.client_key("k_pass", "ed25519", "s3cret", true);
    let host = sshd.host_for(&key);
    let err = sshd.connect(&known, &host, None, None, t).err().unwrap();
    assert_eq!(err.kind, ErrorKind::AuthFailed, "{err}");
    let err = sshd
        .connect(&known, &host, Some("wrong"), None, t)
        .err()
        .unwrap();
    assert_eq!(err.kind, ErrorKind::AuthFailed, "{err}");
    sshd.connect(&known, &host, Some("s3cret"), None, t)
        .unwrap()
        .close_and_wait();

    // A valid key the server does not know.
    let stranger = sshd.client_key("k_stranger", "ed25519", "", false);
    let err = sshd
        .connect(&known, &sshd.host_for(&stranger), None, None, t)
        .err()
        .unwrap();
    assert_eq!(err.kind, ErrorKind::AuthFailed);

    // Missing key file and missing path.
    let missing = sshd.path("does-not-exist");
    let err = sshd
        .connect(&known, &sshd.host_for(&missing), None, None, t)
        .err()
        .unwrap();
    assert_eq!(err.kind, ErrorKind::KeyFile);
    let mut no_path = sshd.host();
    no_path.key_path = None;
    assert_eq!(
        sshd.connect(&known, &no_path, None, None, t)
            .err()
            .unwrap()
            .kind,
        ErrorKind::KeyFile
    );

    // Password authentication without a password / with a rejected one.
    let mut pw = sshd.host();
    pw.auth = "password".into();
    pw.key_path = None;
    assert_eq!(
        sshd.connect(&known, &pw, None, None, t).err().unwrap().kind,
        ErrorKind::PasswordRequired
    );
    assert_eq!(
        sshd.connect(&known, &pw, Some("nope"), None, t)
            .err()
            .unwrap()
            .kind,
        ErrorKind::AuthFailed
    );
}

// ---- Addresses and timeouts ----

#[test]
fn ipv6_literals_connect_and_use_bracketed_known_host_keys() {
    let sshd = sshd_or_skip!(ServerOptions {
        listen: "::1",
        ..ServerOptions::default()
    });
    let dir = tempfile::tempdir().unwrap();
    let known = Arc::new(KnownHosts::new(dir.path()));
    let host = sshd.host();
    let t = Timeouts::default();
    assert_eq!(host.host, "::1");
    let accept = AcceptedKey {
        fingerprint: sshd.host_key_fingerprint("ed25519"),
        replace: false,
    };
    sshd.connect(&known, &host, None, Some(accept), t)
        .unwrap()
        .close_and_wait();
    let text = fs::read_to_string(dir.path().join("known_hosts.json")).unwrap();
    assert!(text.contains(&format!("[::1]:{}", sshd.port)), "{text}");
    // Bracketed input is the same host.
    let mut bracketed = host.clone();
    bracketed.host = "[::1]".into();
    sshd.connect(&known, &bracketed, None, None, t)
        .unwrap()
        .close_and_wait();
}

#[test]
fn every_resolved_address_is_tried() {
    // `localhost` usually resolves to ::1 and 127.0.0.1; the server listens on IPv4 only.
    let sshd = sshd_or_skip!(ServerOptions::default());
    let mut host = sshd.host();
    host.host = "localhost".into();
    let dir = tempfile::tempdir().unwrap();
    let known = Arc::new(KnownHosts::new(dir.path()));
    sshd.trust(&known, &host, "ed25519");
    sshd.connect(&known, &host, None, None, Timeouts::default())
        .unwrap()
        .close_and_wait();
}

#[test]
fn a_server_that_never_answers_times_out_instead_of_hanging() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let accepted = Arc::new(Mutex::new(Vec::new()));
    let keep = accepted.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            keep.lock().unwrap().push(stream);
        }
    });
    let host = Host {
        id: "silent".into(),
        name: "silent".into(),
        group: "Default".into(),
        host: "127.0.0.1".into(),
        port,
        username: "u".into(),
        auth: "password".into(),
        agent_socket: None,
        key_path: None,
        save_password: false,
        jump_ids: vec![],
        auto_reconnect: false,
        mfa: false,
        production: false,
        tmux: None,
    };
    let dir = tempfile::tempdir().unwrap();
    let known = Arc::new(KnownHosts::new(dir.path()));
    let timeouts = Timeouts {
        handshake_ms: 1500,
        ..Timeouts::default()
    };
    let started = Instant::now();
    let err = connect(
        Arc::new(Collector::default()),
        known,
        ConnectParams {
            exchange: None,
            host,
            secret: Some("pw".into()),
            cols: 80,
            rows: 24,
            accept: None,
            timeouts,
        },
    )
    .err()
    .unwrap();
    assert_eq!(err.kind, ErrorKind::Timeout, "{err}");
    assert!(started.elapsed() < Duration::from_secs(10));
}

// ---- Terminal ----

#[test]
fn terminal_round_trip_and_remote_exit() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    c.input("echo marker-$((20+22))\n");
    assert!(
        c.terminal_contains("marker-42", Duration::from_secs(15)),
        "no output"
    );
    c.input("exit\n");
    assert!(c.events.has_closed(Duration::from_secs(15)));
    assert_eq!(c.events.closed().unwrap()["reason"], "remote_closed");
    c.wait_finished();
}

#[test]
fn losing_the_connection_is_reported() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let pids = sshd.server_pids();
    assert!(!pids.is_empty(), "no connection process");
    signal("-KILL", &pids);
    assert!(
        c.events.has_closed(Duration::from_secs(20)),
        "the loss was not noticed"
    );
    let closed = c.events.closed().unwrap();
    assert!(
        closed["reason"] == "connection_lost" || closed["reason"] == "remote_closed",
        "{closed}"
    );
    c.wait_finished();
}

#[test]
fn a_stalled_server_times_out_and_disconnecting_stays_responsive() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let timeouts = Timeouts {
        operation_ms: 1500,
        ..Timeouts::default()
    };
    let c = sshd
        .connect(&known, &sshd.host(), None, None, timeouts)
        .unwrap();
    // Make sure SFTP works first, then freeze the server process that owns the connection.
    let (_wd, root) = work_dir();
    c.list(&root).unwrap();
    let pids = sshd.server_pids();
    assert!(!pids.is_empty(), "no connection process");
    signal("-STOP", &pids);

    let started = Instant::now();
    let err = c.list(&root).err().unwrap();
    assert_eq!(err.kind, ErrorKind::Timeout, "{err}");
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "{:?}",
        started.elapsed()
    );

    let started = Instant::now();
    c.handle.close();
    let deadline = Instant::now() + Duration::from_secs(15);
    while !c.closer.is_finished() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    signal("-CONT", &pids);
    assert!(c.closer.is_finished(), "disconnect did not complete");
    assert!(
        started.elapsed() < Duration::from_secs(12),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(c.events.closed().unwrap()["reason"], "user");
}

#[test]
fn a_slow_server_is_waited_for_until_the_operation_timeout_not_the_keepalive_interval() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    // The keepalive interval is far shorter than the time the server stays silent below.
    let timeouts = Timeouts {
        operation_ms: 20_000,
        keepalive_secs: 1,
        ..Timeouts::default()
    };
    let c = sshd
        .connect(&known, &sshd.host(), None, None, timeouts)
        .unwrap();
    let (_wd, root) = work_dir();
    c.list(&root).unwrap();
    let pids = sshd.server_pids();
    assert!(!pids.is_empty(), "no connection process");
    signal("-STOP", &pids);
    let resume = pids.clone();
    let resumer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(4));
        signal("-CONT", &resume);
    });

    let started = Instant::now();
    let listing = c.list(&root);
    resumer.join().unwrap();
    assert!(listing.is_ok(), "{:?}", listing.err());
    assert!(
        started.elapsed() >= Duration::from_secs(3),
        "{:?}",
        started.elapsed()
    );
    // The connection is still fine afterwards, and keepalives keep going out.
    c.list(&root).unwrap();
    assert!(c.events.closed().is_none());
    c.close_and_wait();
}

#[test]
fn losing_only_the_sftp_channel_does_not_end_the_session() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    c.list(&root).unwrap(); // opens the SFTP channel
    let sftp_pids = sshd.sftp_server_pids();
    if sftp_pids.is_empty() {
        eprintln!("skipping: the SFTP server process of the connection was not found");
        c.close_and_wait();
        return;
    }
    signal("-KILL", &sftp_pids);

    // Requests fail while the SFTP channel is gone...
    let mut failed = false;
    for _ in 0..3 {
        if c.list(&root).is_err() {
            failed = true;
            break;
        }
    }
    assert!(failed, "the SFTP server was not stopped");
    // ...but the shell is untouched,
    c.input("echo STILL-ALIVE-$((6*7))\n");
    assert!(
        c.terminal_contains("STILL-ALIVE-42", Duration::from_secs(10)),
        "the terminal did not survive"
    );
    assert!(c.events.closed().is_none(), "{:?}", c.events.closed());
    // and a new SFTP channel is opened on demand.
    assert!(c.list(&root).is_ok());
    c.close_and_wait();
}

#[test]
fn terminal_input_is_buffered_while_the_server_is_not_reading() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    // `sleep` does not read the terminal: input piles up in the pty and then in the SSH window.
    c.input("sleep 5; cat > /dev/null\n");
    std::thread::sleep(Duration::from_millis(500));
    let line = format!("{}\n", "a".repeat(120));
    let big: Vec<u8> = line.as_bytes().repeat(32 * 1024); // about 4 MB
    for chunk in big.chunks(64 * 1024) {
        c.ask(|reply| Cmd::Input {
            data: chunk.to_vec(),
            reply,
        })
        .unwrap();
    }
    // While the input is stuck, the worker must stay responsive.
    let (_wd, root) = work_dir();
    let started = Instant::now();
    c.list(&root).unwrap();
    assert!(started.elapsed() < Duration::from_secs(4));
    // Once `cat` runs, everything is delivered; the marker at the end proves nothing was dropped.
    std::thread::sleep(Duration::from_secs(6));
    c.input("\x04");
    std::thread::sleep(Duration::from_millis(300));
    c.input("echo END-$((40+2))\n");
    assert!(
        c.terminal_contains("END-42", Duration::from_secs(60)),
        "the input after the stall never arrived"
    );
    c.close_and_wait();
}

#[test]
fn oversized_input_is_rejected_before_acknowledgement() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let err = c
        .ask(|reply| Cmd::Input {
            data: vec![b'x'; 8 * 1024 * 1024 + 1],
            reply,
        })
        .unwrap_err();
    assert!(err.message.contains("not queued"));
    c.input("echo INPUT-$((1+2))\n");
    assert!(c.terminal_contains("INPUT-3", Duration::from_secs(5)));
    c.close_and_wait();
}

// ---- SFTP ----

#[test]
fn listing_resolves_symlinks_and_stat_reports_types() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    fs::write(root.join("file.txt"), b"hello").unwrap();
    fs::create_dir(root.join("sub")).unwrap();
    std::os::unix::fs::symlink(root.join("sub"), root.join("link_dir")).unwrap();
    std::os::unix::fs::symlink(root.join("file.txt"), root.join("link_file")).unwrap();
    std::os::unix::fs::symlink(root.join("missing"), root.join("dangling")).unwrap();

    let list = c.list(&root).unwrap();
    assert_eq!(
        names(&list),
        ["link_dir", "sub", "dangling", "file.txt", "link_file"]
    );
    let by = |n: &str| list.entries.iter().find(|e| e.name == n).unwrap().clone();
    assert!(by("link_dir").is_dir && by("link_dir").is_symlink);
    assert!(by("sub").is_dir && !by("sub").is_symlink);
    assert!(!by("link_file").is_dir && by("link_file").is_symlink);
    assert_eq!(
        by("link_file").size,
        5,
        "a link to a file shows the target's size"
    );
    assert!(!by("dangling").is_dir && by("dangling").is_symlink);
    assert!(list.entries.iter().all(|e| !e.link_unresolved));
    assert_eq!(by("file.txt").path, format!("{}/file.txt", root.display()));

    let stat = c
        .stat(&[
            &root.join("file.txt"),
            &root.join("link_dir"),
            &root.join("nothing"),
        ])
        .unwrap();
    assert!(!stat[0].as_ref().unwrap().is_dir);
    let link = stat[1].as_ref().unwrap();
    assert!(link.is_dir && link.is_symlink);
    assert!(stat[2].is_none());

    // Listing a symlink to a directory works like listing the directory.
    fs::write(root.join("sub").join("inner.txt"), b"x").unwrap();
    assert_eq!(
        names(&c.list(&root.join("link_dir")).unwrap()),
        ["inner.txt"]
    );
    c.close_and_wait();
}

#[test]
fn symlink_lookups_are_budgeted_for_huge_listings() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    fs::create_dir(root.join("target")).unwrap();
    for i in 0..150 {
        std::os::unix::fs::symlink(root.join("target"), root.join(format!("l{i:03}"))).unwrap();
    }
    let list = c.list(&root).unwrap();
    let unresolved = list.entries.iter().filter(|e| e.link_unresolved).count();
    let resolved_dirs = list
        .entries
        .iter()
        .filter(|e| e.is_symlink && e.is_dir)
        .count();
    assert_eq!(resolved_dirs + unresolved, 150);
    assert!(
        unresolved > 0 && resolved_dirs > 0,
        "{resolved_dirs}/{unresolved}"
    );
    c.close_and_wait();
}

#[test]
fn folder_download_copies_regular_files_only_and_reports_what_it_skipped() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    let src = root.join("src");
    fs::create_dir_all(src.join("sub")).unwrap();
    fs::write(src.join("a.txt"), b"alpha").unwrap();
    fs::write(src.join("sub").join("b.txt"), b"beta").unwrap();
    std::os::unix::fs::symlink(src.join("a.txt"), src.join("link")).unwrap();
    mkfifo(&src.join("pipe"));

    let dst = root.join("dst");
    let task = c.download(&src, &dst, ConflictPolicy::Fail);
    let done = c.finish(&task);
    assert_eq!(done["error"], Value::Null, "{done}");
    assert_eq!(fs::read(dst.join("a.txt")).unwrap(), b"alpha");
    assert_eq!(fs::read(dst.join("sub").join("b.txt")).unwrap(), b"beta");
    assert!(!dst.join("link").exists() && !dst.join("pipe").exists());
    assert_eq!(done["skipped_total"], 2);
    let notes = done["skipped"].to_string();
    assert!(
        notes.contains("symbolic link") && notes.contains("named pipe"),
        "{notes}"
    );
    assert_eq!(done["transferred"], 9);
    assert!(leftovers(&dst).is_empty());

    // Merging into an existing folder needs an explicit decision.
    let task = c.download(&src, &dst, ConflictPolicy::Fail);
    assert_eq!(c.finish(&task)["error_kind"], "already_exists");
    fs::write(dst.join("a.txt"), b"local edit").unwrap();
    let task = c.download(&src, &dst, ConflictPolicy::Skip);
    let skipped = c.finish(&task);
    assert_eq!(skipped["error"], Value::Null, "{skipped}");
    assert_eq!(fs::read(dst.join("a.txt")).unwrap(), b"local edit");
    let task = c.download(&src, &dst, ConflictPolicy::Overwrite);
    assert_eq!(c.finish(&task)["error"], Value::Null);
    assert_eq!(fs::read(dst.join("a.txt")).unwrap(), b"alpha");

    // A special file named directly is refused instead of hanging the worker.
    let started = Instant::now();
    let task = c.download(
        &src.join("pipe"),
        &root.join("pipe.out"),
        ConflictPolicy::Fail,
    );
    let refused = c.finish(&task);
    assert!(
        refused["error"].as_str().unwrap().contains("named pipe"),
        "{refused}"
    );
    assert!(started.elapsed() < Duration::from_secs(5));
    assert!(!root.join("pipe.out").exists());
    c.close_and_wait();
}

#[test]
fn single_file_download_is_atomic_and_cleans_up_after_a_failure() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    fs::write(root.join("remote.bin"), vec![7u8; 300_000]).unwrap();
    let out = root.join("out.bin");

    let task = c.download(&root.join("remote.bin"), &out, ConflictPolicy::Fail);
    let done = c.finish(&task);
    assert_eq!(done["error"], Value::Null);
    assert!(done.get("uploaded").is_none());
    assert_eq!(fs::read(&out).unwrap().len(), 300_000);

    // The existing local file is protected unless the user agreed to overwrite.
    fs::write(&out, b"precious").unwrap();
    let task = c.download(&root.join("remote.bin"), &out, ConflictPolicy::Fail);
    assert_eq!(c.finish(&task)["error_kind"], "already_exists");
    assert_eq!(fs::read(&out).unwrap(), b"precious");

    // A missing remote file leaves nothing behind and does not touch the destination.
    let task = c.download(&root.join("missing.bin"), &out, ConflictPolicy::Overwrite);
    assert!(c.finish(&task)["error"].is_string());
    assert_eq!(fs::read(&out).unwrap(), b"precious");
    assert!(leftovers(&root).is_empty());
    c.close_and_wait();
}

#[test]
fn upload_replaces_files_atomically_and_honours_the_conflict_policy() {
    use std::os::unix::fs::PermissionsExt;
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    let local = root.join("local.txt");
    fs::write(&local, b"new content").unwrap();
    let remote = root.join("remote.txt");

    let task = c.upload(&local, &remote, ConflictPolicy::Fail);
    let done = c.finish(&task);
    assert_eq!(done["error"], Value::Null);
    assert_eq!(done["uploaded"]["session_id"], c.sid);
    assert_eq!(done["uploaded"]["remote"], remote.to_str().unwrap());
    assert_eq!(fs::read(&remote).unwrap(), b"new content");
    assert!(leftovers(&root).is_empty());

    fs::write(&remote, b"original").unwrap();
    fs::set_permissions(&remote, fs::Permissions::from_mode(0o751)).unwrap();
    let task = c.upload(&local, &remote, ConflictPolicy::Fail);
    let refused = c.finish(&task);
    assert_eq!(refused["error_kind"], "already_exists", "{refused}");
    assert!(refused.get("uploaded").is_none());
    assert_eq!(fs::read(&remote).unwrap(), b"original");

    let task = c.upload(&local, &remote, ConflictPolicy::Skip);
    let skipped = c.finish(&task);
    assert_eq!(skipped["error"], Value::Null);
    assert_eq!(skipped["skipped_total"], 1);
    assert_eq!(fs::read(&remote).unwrap(), b"original");

    let task = c.upload(&local, &remote, ConflictPolicy::Overwrite);
    let done = c.finish(&task);
    assert_eq!(done["error"], Value::Null);
    assert_eq!(done["uploaded"]["session_id"], c.sid);
    assert_eq!(done["uploaded"]["remote"], remote.to_str().unwrap());
    assert_eq!(fs::read(&remote).unwrap(), b"new content");
    let mode = fs::metadata(&remote).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o751, "the permissions of the replaced file are kept");
    assert!(leftovers(&root).is_empty());

    // Overwriting through a symbolic link replaces the target, not the link.
    let target = root.join("target.txt");
    fs::write(&target, b"old target").unwrap();
    let link = root.join("link.txt");
    std::os::unix::fs::symlink(&target, &link).unwrap();
    let task = c.upload(&local, &link, ConflictPolicy::Overwrite);
    assert_eq!(c.finish(&task)["error"], Value::Null);
    assert!(fs::symlink_metadata(&link)
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(fs::read(&target).unwrap(), b"new content");
    c.close_and_wait();
}

#[test]
fn overwrite_refuses_to_truncate_when_sibling_creation_is_denied() {
    use std::os::unix::fs::PermissionsExt;
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    let local = root.join("source");
    fs::write(&local, b"replacement").unwrap();
    let dir = root.join("restricted");
    fs::create_dir(&dir).unwrap();
    let remote = dir.join("writable");
    fs::write(&remote, b"original").unwrap();
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
    // A privileged test runner may bypass directory permissions.
    let restricted = fs::File::create_new(dir.join("probe")).is_err();
    let done = restricted.then(|| c.finish(&c.upload(&local, &remote, ConflictPolicy::Overwrite)));
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    if let Some(done) = done {
        assert!(
            done["error"].as_str().unwrap().contains("temporary file"),
            "{done}"
        );
        assert_eq!(fs::read(&remote).unwrap(), b"original");
        assert!(leftovers(&dir).is_empty());
    }
    c.close_and_wait();
}

#[test]
fn denied_permission_update_keeps_the_original_destination() {
    let sshd = sshd_or_skip!(ServerOptions {
        deny_setstat: true,
        ..ServerOptions::default()
    });
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    let local = root.join("source");
    let remote = root.join("destination");
    fs::write(&local, b"replacement").unwrap();
    fs::write(&remote, b"original").unwrap();
    let done = c.finish(&c.upload(&local, &remote, ConflictPolicy::Overwrite));
    assert!(
        done["error"]
            .as_str()
            .unwrap()
            .contains("preserve permissions"),
        "{done}"
    );
    assert_eq!(fs::read(&remote).unwrap(), b"original");
    assert!(leftovers(&root).is_empty());
    c.close_and_wait();
}

#[test]
fn changed_size_never_publishes_an_incomplete_upload_or_download() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd
        .connect(&known, &sshd.host(), None, None, slow(8))
        .unwrap();
    let (_wd, root) = work_dir();
    let src = root.join("changing");
    let dst = root.join("destination");
    fs::write(&dst, b"keep").unwrap();
    for (upload, size) in [(true, 0), (false, 0), (true, 9 * 1024 * 1024)] {
        sparse_file(&src, 8 * 1024 * 1024);
        let task = if upload {
            c.upload(&src, &dst, ConflictPolicy::Overwrite)
        } else {
            c.download(&src, &dst, ConflictPolicy::Overwrite)
        };
        assert!(c.started(&task));
        fs::File::options()
            .write(true)
            .open(&src)
            .unwrap()
            .set_len(size)
            .unwrap();
        let done = c.finish(&task);
        assert_eq!(done["error_kind"], "integrity", "{done}");
        assert_eq!(fs::read(&dst).unwrap(), b"keep");
        assert!(leftovers(&root).is_empty());
    }
    c.close_and_wait();
}

#[test]
fn staged_server_copy_preserves_private_and_executable_modes() {
    use std::os::unix::fs::PermissionsExt;
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let source = sshd.quick(&known);
    let destination = sshd.quick(&known);
    let (_wd, root) = work_dir();
    let src = root.join("source");
    let dst = root.join("dest");
    let scratch = tempfile::tempdir().unwrap();
    let input = scratch.path().join("input");
    fs::create_dir(&input).unwrap();
    let stage = Arc::new(crate::staging::Stage::new(scratch));
    let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o7777;
    fs::create_dir_all(src.join("bin")).unwrap();
    fs::write(src.join("private"), b"sample").unwrap();
    fs::write(src.join("bin/script"), b"script").unwrap();
    for (path, bits) in [
        ("", 0o700),
        ("bin", 0o750),
        ("bin/script", 0o751),
        ("private", 0o600),
    ] {
        fs::set_permissions(src.join(path), fs::Permissions::from_mode(bits)).unwrap();
    }
    for name in ["private", "tree"] {
        let (from, to) = if name == "tree" {
            (src.clone(), dst.clone())
        } else {
            (src.join(name), root.join("single"))
        };
        let local = input.join(name);
        let task = uuid::Uuid::new_v4().to_string();
        source
            .tx()
            .send(Cmd::Download {
                remote: from.to_str().unwrap().into(),
                local: local.to_str().unwrap().into(),
                task_id: task.clone(),
                policy: ConflictPolicy::Strict,
                stage: Some(stage.clone()),
            })
            .unwrap();
        let downloaded = source.finish(&task);
        assert_eq!(downloaded["error"], Value::Null, "{downloaded}");
        let task = uuid::Uuid::new_v4().to_string();
        destination
            .tx()
            .send(Cmd::Upload {
                local: local.to_str().unwrap().into(),
                remote: to.to_str().unwrap().into(),
                task_id: task.clone(),
                policy: ConflictPolicy::Strict,
                stage: Some(stage.clone()),
            })
            .unwrap();
        let uploaded = destination.finish(&task);
        assert_eq!(uploaded["error"], Value::Null, "{uploaded}");
        assert_eq!(mode(&from), mode(&to));
    }
    for path in ["bin", "bin/script", "private"] {
        assert_eq!(mode(&src.join(path)), mode(&dst.join(path)));
    }
    assert_eq!(fs::read(dst.join("private")).unwrap(), b"sample");
    fs::set_permissions(&dst, fs::Permissions::from_mode(0o755)).unwrap();
    let task = uuid::Uuid::new_v4().to_string();
    destination
        .tx()
        .send(Cmd::Upload {
            local: input.join("tree").to_str().unwrap().into(),
            remote: dst.to_str().unwrap().into(),
            task_id: task.clone(),
            policy: ConflictPolicy::Skip,
            stage: Some(stage),
        })
        .unwrap();
    let merged = destination.finish(&task);
    assert_eq!(merged["error"], Value::Null, "{merged}");
    assert_eq!(merged["skipped_total"], 2);
    assert_eq!(mode(&dst), 0o755);
    source.close_and_wait();
    destination.close_and_wait();
}

#[test]
fn a_cancelled_upload_leaves_the_destination_and_the_folder_untouched() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd
        .connect(&known, &sshd.host(), None, None, slow(5))
        .unwrap();
    let (_wd, root) = work_dir();
    let big = root.join("big.bin");
    sparse_file(&big, 64 * 1024 * 1024);
    let remote = root.join("dest.bin");
    fs::write(&remote, b"keep me").unwrap();

    let task = c.upload(&big, &remote, ConflictPolicy::Overwrite);
    assert!(c.started(&task), "the upload never started");
    c.cancel(&task);
    let done = c.finish(&task);
    assert_eq!(done["error_kind"], "cancelled", "{done}");
    assert_eq!(fs::read(&remote).unwrap(), b"keep me");
    assert!(leftovers(&root).is_empty(), "{:?}", leftovers(&root));

    // The session is still usable afterwards.
    let small = root.join("small.txt");
    fs::write(&small, b"ok").unwrap();
    let task = c.upload(&small, &root.join("small.out"), ConflictPolicy::Fail);
    assert_eq!(c.finish(&task)["error"], Value::Null);
    c.close_and_wait();
}

#[test]
fn a_cancelled_download_removes_its_partial_file() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd
        .connect(&known, &sshd.host(), None, None, slow(5))
        .unwrap();
    let (_wd, root) = work_dir();
    let big = root.join("big.bin");
    sparse_file(&big, 64 * 1024 * 1024);
    let out = root.join("out.bin");

    let task = c.download(&big, &out, ConflictPolicy::Fail);
    assert!(c.started(&task), "the download never started");
    c.cancel(&task);
    let done = c.finish(&task);
    assert_eq!(done["error_kind"], "cancelled", "{done}");
    assert!(!out.exists());
    assert!(leftovers(&root).is_empty());
    c.close_and_wait();
}

#[test]
fn a_destination_created_during_an_upload_is_preserved_and_retryable() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd
        .connect(&known, &sshd.host(), None, None, slow(3))
        .unwrap();
    let (_wd, root) = work_dir();
    let big = root.join("big.bin");
    sparse_file(&big, 8 * 1024 * 1024);
    let out = root.join("out.bin");
    let task = c.upload(&big, &out, ConflictPolicy::Fail);
    assert!(c.started(&task));
    fs::write(&out, b"created meanwhile").unwrap();
    let done = c.finish(&task);
    assert_eq!(done["error_kind"], "already_exists", "{done}");
    assert_eq!(done["retry"]["remote"], out.to_str().unwrap());
    assert_eq!(done["retry"]["local"], big.to_str().unwrap());
    assert_eq!(fs::read(&out).unwrap(), b"created meanwhile");
    assert!(leftovers(&root).is_empty());
    c.close_and_wait();
}

#[test]
fn a_destination_created_during_a_download_is_not_replaced_unless_asked() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd
        .connect(&known, &sshd.host(), None, None, slow(3))
        .unwrap();
    let (_wd, root) = work_dir();
    let big = root.join("big.bin");
    sparse_file(&big, 16 * 1024 * 1024);
    let out = root.join("out.bin");

    // Fail: the file that appeared while the data was coming down stays as it is.
    let task = c.download(&big, &out, ConflictPolicy::Fail);
    assert!(c.started(&task), "the download never started");
    fs::write(&out, b"created meanwhile").unwrap();
    let done = c.finish(&task);
    assert_eq!(done["error_kind"], "already_exists", "{done}");
    assert_eq!(fs::read(&out).unwrap(), b"created meanwhile");
    assert!(leftovers(&root).is_empty());

    assert_eq!(done["retry"]["local"], out.to_str().unwrap());
    assert_eq!(done["retry"]["remote"], big.to_str().unwrap());

    // Skip: same, reported as skipped rather than as a failure.
    fs::remove_file(&out).unwrap();
    let task = c.download(&big, &out, ConflictPolicy::Skip);
    assert!(c.started(&task), "the download never started");
    fs::write(&out, b"created meanwhile").unwrap();
    let done = c.finish(&task);
    assert_eq!(done["error"], Value::Null, "{done}");
    assert_eq!(done["skipped_total"], 1, "{done}");
    assert_eq!(fs::read(&out).unwrap(), b"created meanwhile");
    assert!(leftovers(&root).is_empty());

    // Overwrite replaces it, as the user asked.
    let task = c.download(&big, &out, ConflictPolicy::Overwrite);
    assert!(c.started(&task), "the download never started");
    fs::write(&out, b"created meanwhile").unwrap();
    let done = c.finish(&task);
    assert_eq!(done["error"], Value::Null, "{done}");
    assert_eq!(fs::metadata(&out).unwrap().len(), 16 * 1024 * 1024);
    c.close_and_wait();
}

#[test]
fn queued_transfers_can_be_cancelled_before_they_start() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd
        .connect(&known, &sshd.host(), None, None, slow(5))
        .unwrap();
    let (_wd, root) = work_dir();
    let big = root.join("big.bin");
    sparse_file(&big, 32 * 1024 * 1024);
    let small = root.join("small.txt");
    fs::write(&small, b"x").unwrap();

    let first = c.upload(&big, &root.join("one.bin"), ConflictPolicy::Fail);
    let second = c.upload(&small, &root.join("two.txt"), ConflictPolicy::Fail);
    assert!(c.started(&first));
    c.cancel(&second);
    c.cancel(&first);
    assert_eq!(c.finish(&first)["error_kind"], "cancelled");
    assert_eq!(c.finish(&second)["error_kind"], "cancelled");
    assert!(!root.join("two.txt").exists());
    c.close_and_wait();
}

#[test]
fn folder_upload_skips_special_files_and_merges_only_when_told_to() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    let src = root.join("up");
    fs::create_dir_all(src.join("deep").join("er")).unwrap();
    fs::write(src.join("one.txt"), b"1").unwrap();
    fs::write(src.join("deep").join("er").join("two.txt"), b"22").unwrap();
    std::os::unix::fs::symlink(src.join("one.txt"), src.join("link")).unwrap();
    mkfifo(&src.join("pipe"));
    let dst = root.join("remote_up");

    let task = c.upload(&src, &dst, ConflictPolicy::Fail);
    let done = c.finish(&task);
    assert_eq!(done["error"], Value::Null, "{done}");
    assert_eq!(fs::read(dst.join("one.txt")).unwrap(), b"1");
    assert_eq!(
        fs::read(dst.join("deep").join("er").join("two.txt")).unwrap(),
        b"22"
    );
    assert!(!dst.join("link").exists() && !dst.join("pipe").exists());
    assert_eq!(done["skipped_total"], 2);
    assert_eq!(done["transferred"], 3);

    let task = c.upload(&src, &dst, ConflictPolicy::Fail);
    assert_eq!(c.finish(&task)["error_kind"], "already_exists");
    fs::write(dst.join("one.txt"), b"remote edit").unwrap();
    let task = c.upload(&src, &dst, ConflictPolicy::Skip);
    assert_eq!(c.finish(&task)["error"], Value::Null);
    assert_eq!(fs::read(dst.join("one.txt")).unwrap(), b"remote edit");
    let task = c.upload(&src, &dst, ConflictPolicy::Overwrite);
    assert_eq!(c.finish(&task)["error"], Value::Null);
    assert_eq!(fs::read(dst.join("one.txt")).unwrap(), b"1");
    assert!(leftovers(&dst).is_empty());

    // A special file named directly is refused.
    let task = c.upload(
        &src.join("pipe"),
        &root.join("pipe.remote"),
        ConflictPolicy::Fail,
    );
    assert!(c.finish(&task)["error"].is_string());
    c.close_and_wait();
}

#[test]
fn browsing_and_the_terminal_keep_working_during_a_transfer() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd
        .connect(&known, &sshd.host(), None, None, slow(8))
        .unwrap();
    let (_wd, root) = work_dir();
    let big = root.join("big.bin");
    sparse_file(&big, 32 * 1024 * 1024);

    let task = c.upload(&big, &root.join("copy.bin"), ConflictPolicy::Fail);
    assert!(c.started(&task));
    // The listing, a mkdir and a keystroke are all served between two chunks.
    let started = Instant::now();
    let list = c.list(&root).unwrap();
    assert!(names(&list).contains(&"big.bin".to_string()));
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "{:?}",
        started.elapsed()
    );
    c.ask(|reply| Cmd::Mkdir {
        path: root.join("made").to_string_lossy().to_string(),
        reply,
    })
    .unwrap();
    assert!(root.join("made").is_dir());
    c.input("echo during-transfer-$((1+1))\n");
    assert!(c.terminal_contains("during-transfer-2", Duration::from_secs(10)));
    let log = c.events.log.lock().unwrap();
    assert!(
        final_progress_of(&log, &task).is_none(),
        "the transfer finished before the other requests were served"
    );
    drop(log);
    c.cancel(&task);
    c.finish(&task);
    c.close_and_wait();
}

#[test]
fn folders_can_be_removed_and_symlinks_are_unlinked_not_followed() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    fs::create_dir(root.join("keep")).unwrap();
    fs::write(root.join("keep").join("f"), b"x").unwrap();
    std::os::unix::fs::symlink(root.join("keep"), root.join("link")).unwrap();
    c.ask(|reply| Cmd::Remove {
        path: root.join("link").to_string_lossy().to_string(),
        is_dir: false,
        reply,
    })
    .unwrap();
    assert!(!root.join("link").exists());
    assert!(root.join("keep").join("f").exists());
    let err = c
        .ask(|reply| Cmd::Remove {
            path: root.join("keep").to_string_lossy().to_string(),
            is_dir: true,
            reply,
        })
        .err()
        .unwrap();
    assert!(
        err.message.contains("not empty") || err.message.contains("folder"),
        "{err}"
    );
    c.close_and_wait();
}

// ---- Manual checks against a real Linux server ----

/// Connects to the server named by `THE_ONLY_SSH_TEST_REMOTE=host:port:user:private_key_file`, like
/// the UI would: the key the server presents is confirmed on first contact. `None` (with a
/// message) when the variable is not set.
fn remote_client() -> Option<(tempfile::TempDir, Client)> {
    let Ok(spec) = std::env::var("THE_ONLY_SSH_TEST_REMOTE") else {
        eprintln!("THE_ONLY_SSH_TEST_REMOTE is not set");
        return None;
    };
    let parts: Vec<&str> = spec.splitn(4, ':').collect();
    assert_eq!(parts.len(), 4, "expected host:port:user:private_key_file");
    let host = Host {
        id: "remote".into(),
        name: "remote".into(),
        group: "Default".into(),
        host: parts[0].into(),
        port: parts[1].parse().expect("port"),
        username: parts[2].into(),
        auth: "key".into(),
        agent_socket: None,
        key_path: Some(parts[3].into()),
        save_password: false,
        jump_ids: vec![],
        auto_reconnect: false,
        mfa: false,
        production: false,
        tmux: None,
    };
    let known_dir = tempfile::tempdir().unwrap();
    let known = Arc::new(KnownHosts::new(known_dir.path()));
    let t = Timeouts::default();
    let err = connect_client(&known, &host, None, None, t).err().unwrap();
    assert_eq!(err.kind, ErrorKind::HostKeyUnknown, "{err}");
    let accept = AcceptedKey {
        fingerprint: err.details.unwrap()["fingerprint"]
            .as_str()
            .unwrap()
            .to_string(),
        replace: false,
    };
    let client = connect_client(&known, &host, None, Some(accept), t).unwrap();
    Some((known_dir, client))
}

/// Uploads and downloads must work whatever SSH server software is on the other side. Some
/// (Dropbear, for instance) advertise a channel window smaller than one SFTP packet:
///
/// `THE_ONLY_SSH_TEST_REMOTE=127.0.0.1:2223:demo:/path/to/private_key cargo test remote_transfers -- --ignored --nocapture`
#[test]
#[ignore = "needs a Linux sshd: set THE_ONLY_SSH_TEST_REMOTE=host:port:user:private_key_file"]
fn remote_transfers_round_trip_whatever_the_server_software() {
    let Some((_known_dir, c)) = remote_client() else {
        return;
    };
    let (_wd, root) = work_dir();
    let data: Vec<u8> = (0..3 * 1024 * 1024u32)
        .map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8)
        .collect();
    let local = root.join("payload.bin");
    fs::write(&local, &data).unwrap();
    let home = PathBuf::from(c.list(Path::new(".")).unwrap().path);
    let remote = home.join(format!("the-only-ssh-test-{}.bin", std::process::id()));

    let task = c.upload(&local, &remote, ConflictPolicy::Fail);
    let done = c.finish(&task);
    assert_eq!(done["error"], Value::Null, "upload failed: {done}");
    let size = c.stat(&[remote.as_path()]).unwrap()[0]
        .as_ref()
        .unwrap()
        .size;
    assert_eq!(size, data.len() as u64);

    let back = root.join("back.bin");
    let task = c.download(&remote, &back, ConflictPolicy::Fail);
    let done = c.finish(&task);
    assert_eq!(done["error"], Value::Null, "download failed: {done}");
    assert!(
        fs::read(&back).unwrap() == data,
        "the downloaded bytes differ"
    );

    // Replacing the file goes through a temporary name and a rename.
    let replacing = c.upload(&local, &remote, ConflictPolicy::Overwrite);
    let done = c.finish(&replacing);
    assert_eq!(done["error"], Value::Null, "overwrite failed: {done}");
    c.ask(|reply| Cmd::Remove {
        path: remote.to_string_lossy().to_string(),
        is_dir: false,
        reply,
    })
    .unwrap();
    // Nothing of these transfers is left behind (other leftovers may stem from earlier runs).
    let leftover = |task: &str| format!(".the-only-ssh-{}.part", &task[..8]);
    let names: Vec<String> = c
        .list(&home)
        .unwrap()
        .entries
        .into_iter()
        .map(|e| e.name)
        .collect();
    for task in [&task, &replacing] {
        assert!(!names.contains(&leftover(task)), "{names:?}");
    }
    c.close_and_wait();
}

/// The server monitor reads /proc, which macOS does not have, so it is checked by hand against a
/// Linux `sshd` (for example a container). The account's login shell may be anything (bash, zsh,
/// fish, tcsh, nushell...); the monitor must work regardless:
///
/// `THE_ONLY_SSH_TEST_REMOTE=127.0.0.1:2222:demo:/path/to/private_key cargo test remote_monitor -- --ignored --nocapture`
#[test]
#[ignore = "needs a Linux sshd: set THE_ONLY_SSH_TEST_REMOTE=host:port:user:private_key_file"]
fn remote_monitor_delivers_samples_whatever_the_login_shell() {
    let Some((_known_dir, c)) = remote_client() else {
        return;
    };
    c.tx().send(Cmd::MonitorStart).unwrap();
    let sid = c.sid.clone();
    let has_samples = |log: &Log, n: usize, with_dirs: bool| {
        let samples: Vec<&Value> = log
            .iter()
            .filter(|(name, p)| name == "monitor:stats" && p["session_id"] == sid.as_str())
            .map(|(_, p)| &p["stats"])
            .collect();
        samples.len() >= n
            && (!with_dirs
                || samples
                    .iter()
                    .any(|s| !s["dirs"].as_array().unwrap().is_empty()))
    };
    assert!(
        c.events
            .wait_until(Duration::from_secs(60), |log| has_samples(log, 3, true)),
        "no monitor samples with directory usage arrived; events: {:?}",
        c.events
            .log
            .lock()
            .unwrap()
            .iter()
            .map(|(n, _)| n.clone())
            .collect::<Vec<_>>()
    );

    let log = c.events.log.lock().unwrap();
    let last = log
        .iter()
        .rev()
        .find(|(name, _)| name == "monitor:stats")
        .map(|(_, p)| p["stats"].clone())
        .unwrap();
    drop(log);
    eprintln!("last sample: {last:#}");
    let cpu = last["cpu"].as_f64().unwrap();
    assert!((0.0..=100.0).contains(&cpu), "cpu {cpu}");
    assert!(last["mem_total"].as_u64().unwrap() > 0);
    assert!(last["mem_used"].as_u64().unwrap() <= last["mem_total"].as_u64().unwrap());
    assert!(!last["hostname"].as_str().unwrap().is_empty());
    assert!(!last["kernel"].as_str().unwrap().is_empty());
    assert!(last["disk_total"].as_u64().unwrap() > 0);
    assert!(
        c.events.wait_until(Duration::from_secs(1), |log| {
            !log.iter().any(|(name, _)| name == "monitor:error")
        }),
        "the monitor reported an error"
    );

    // Stopping ends the stream.
    c.tx().send(Cmd::MonitorStop).unwrap();
    std::thread::sleep(Duration::from_secs(1));
    let before = c.events.log.lock().unwrap().len();
    std::thread::sleep(Duration::from_secs(5));
    let after = c.events.log.lock().unwrap().len();
    assert_eq!(before, after, "samples kept arriving after MonitorStop");
    c.close_and_wait();
}

#[test]
fn inspector_and_resume_roundtrip() {
    use super::FileAction;
    use std::os::unix::fs::PermissionsExt;
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    let file = root.join("hello.txt");
    let path = file.to_str().unwrap().to_owned();
    fs::write(&file, "hello").unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
    let run = |action| c.ask(|reply| Cmd::File { action, reply });
    let read = || {
        run(FileAction::Read {
            path: path.clone(),
            tail: false,
        })
        .unwrap()
    };
    let data = read();
    assert_eq!(data["content"], "hello");
    let save = |rev: &Value| {
        run(FileAction::Save {
            path: path.clone(),
            content: "edited".into(),
            revision: rev.as_str().unwrap().into(),
        })
    };
    fs::write(&file, "other").unwrap();
    assert!(save(&data["revision"]).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), "other");
    let result = save(&read()["revision"]).unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), "edited");
    assert_eq!(result["revision"], read()["revision"]);
    assert_eq!(
        fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o640
    );
    let attr = c
        .list(&root)
        .unwrap()
        .entries
        .into_iter()
        .find(|f| f.path == path)
        .unwrap();
    let expected = [attr.perm, attr.uid, attr.gid];
    run(FileAction::Attributes {
        expected,
        path: path.clone(),
        mode: 0o600,
        uid: None,
        gid: None,
    })
    .unwrap();
    assert_eq!(
        fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(run(FileAction::Attributes {
        expected,
        path: path.clone(),
        mode: 0o777,
        uid: None,
        gid: None
    })
    .is_err());
    let link = root.join("link.txt");
    std::os::unix::fs::symlink(&file, &link).unwrap();
    assert!(run(FileAction::Read {
        path: link.to_string_lossy().into(),
        tail: false
    })
    .is_err());
    let partial = root.join("partial.txt");
    fs::write(&partial, "wrong").unwrap();
    assert!(c.finish(&c.download(&file, &partial, ConflictPolicy::Resume))["error"].is_string());
    assert_eq!(fs::read_to_string(&partial).unwrap(), "wrong");
    let data = "abcdef".repeat(210_000);
    fs::write(&file, &data).unwrap();
    let sample = read();
    assert_eq!(sample["truncated"], true);
    assert!(sample["revision"].is_null());
    let tail = run(FileAction::Read {
        path: path.clone(),
        tail: true,
    })
    .unwrap();
    assert_eq!(tail["content"].as_str().unwrap().len(), 65536);
    fs::write(&partial, &data[..222_222]).unwrap();
    let progress = c.finish(&c.download(&file, &partial, ConflictPolicy::Resume));
    assert_eq!(progress["error"], Value::Null, "{progress}");
    assert_eq!(fs::read_to_string(&partial).unwrap(), data);
    assert!(run(FileAction::Move {
        path: path.clone(),
        to: partial.to_string_lossy().into()
    })
    .is_err());
    run(FileAction::Move {
        path,
        to: root.join("moved").to_string_lossy().into(),
    })
    .unwrap();
    assert!(!file.exists());
    assert!(root.join("moved").exists());
    c.close_and_wait();
}

#[test]
fn loopback_forwarding_serves_local_dynamic_and_remote_and_releases_ports() {
    use super::tunnels::Mode;
    use std::io::{Read, Write};
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_d, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    for mode in [Mode::Local, Mode::Dynamic, Mode::Remote] {
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        let target_port = target.local_addr().unwrap().port();
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let rows = c
            .ask(|reply| Cmd::Tunnel {
                action: TunnelAction::Start {
                    mode,
                    port,
                    host: "127.0.0.1".into(),
                    target_port,
                },
                reply,
            })
            .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        if mode == Mode::Dynamic {
            client.write_all(&[5, 1, 0]).unwrap();
            let mut greeting = [0; 2];
            client.read_exact(&mut greeting).unwrap();
            assert_eq!(greeting, [5, 0]);
            client.write_all(&[5, 1, 0, 1, 127, 0, 0, 1]).unwrap();
            client.write_all(&target_port.to_be_bytes()).unwrap();
            let mut reply = [0; 10];
            client.read_exact(&mut reply).unwrap();
            assert_eq!(reply[1], 0);
        }
        target.set_nonblocking(true).unwrap();
        let start = Instant::now();
        let mut peer = loop {
            if let Ok((peer, _)) = target.accept() {
                break peer;
            }
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "no forwarded connection"
            );
            std::thread::sleep(Duration::from_millis(10));
        };
        peer.set_nonblocking(false).unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut data = [0; 5];
        client.write_all(b"hello").unwrap();
        peer.read_exact(&mut data).unwrap();
        assert_eq!(&data, b"hello");
        peer.write_all(b"world").unwrap();
        client.read_exact(&mut data).unwrap();
        assert_eq!(&data, b"world");
        let id = rows[0]["id"].as_str().unwrap().to_string();
        let rows = c
            .ask(|reply| Cmd::Tunnel {
                action: TunnelAction::Stop { id },
                reply,
            })
            .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 0);
    }
    c.close_and_wait();
}

#[test]
fn loopback_jump_requires_trust_for_each_hop_then_serves_sftp() {
    let jump = sshd_or_skip!(ServerOptions::default());
    let gateway = sshd_or_skip!(ServerOptions::default());
    let target = sshd_or_skip!(ServerOptions::default());
    let (_d, known) = trusted_known(&target);
    let mut hop = jump.host();
    hop.id = "gateway".into();
    let mut host = target.host();
    let mut second = gateway.host();
    second.id = "inner".into();
    second.jump_ids = vec![hop.id.clone()];
    host.jump_ids = vec![hop.id.clone(), second.id.clone()];
    let events = Arc::new(Collector::default());
    let attempt = || {
        connect_via(
            events.clone(),
            known.clone(),
            ConnectParams {
                exchange: None,
                host: host.clone(),
                secret: None,
                cols: 80,
                rows: 24,
                accept: None,
                timeouts: Timeouts::default(),
            },
            vec![(hop.clone(), None), (second.clone(), None)],
            None,
        )
    };
    let err = attempt().err().unwrap();
    assert_eq!(err.kind, ErrorKind::HostKeyUnknown);
    assert_eq!(err.details.unwrap()["hop_id"], "gateway");
    jump.trust(&known, &hop, "ed25519");
    let err = attempt().err().unwrap();
    assert_eq!(err.kind, ErrorKind::HostKeyUnknown);
    assert_eq!(err.details.unwrap()["hop_id"], "inner");
    gateway.trust(&known, &second, "ed25519");
    let out = attempt().unwrap();
    let c = Client {
        events,
        sid: out.session_id,
        handle: SessionHandle::new(out.tx, out.closer.clone(), host.id),
        closer: out.closer,
    };
    c.list(Path::new(".")).unwrap();
    c.close_and_wait();
}

#[test]
fn loopback_tmux_and_admin_commands_use_separate_channels() {
    let server = sshd_or_skip!(ServerOptions {
        fixture: true,
        ..Default::default()
    });
    let (_d, known) = trusted_known(&server);
    let mut host = server.host();
    host.tmux = Some("work;exit".into());
    assert!(server
        .connect(&known, &host, None, None, Timeouts::default())
        .is_err());
    host.tmux = Some("work".into());
    let client = server
        .connect(&known, &host, None, None, Timeouts::default())
        .unwrap();
    assert!(client.terminal_contains("attached to work", Duration::from_secs(5)));
    let run = |scope: &str, operation: &str, id: &str| {
        let action = serde_json::from_value(
            serde_json::json!({"scope":scope,"operation":operation,"id":id}),
        )
        .unwrap();
        client.ask(|reply| Cmd::Admin { action, reply })
    };
    let response = run("docker", "list", "").unwrap();
    assert!(response.as_str().unwrap().contains("atlas:latest"));
    assert!(run("services", "logs", "atlas.service")
        .unwrap_err()
        .message
        .contains("journal unavailable"));
    assert_eq!(
        run("services", "restart", "atlas.service").unwrap(),
        "restarted\n"
    );
    client.close_and_wait();
}

#[test]
fn streams_follow_while_interactive_search_and_cancel_without_touching_the_shell() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    let log = root.join("app's : log.txt");
    fs::write(&log, "INFO first\n").unwrap();
    let start = |id: &str, action| {
        c.ask(|reply| Cmd::Stream {
            id: id.into(),
            action,
            reply,
        })
    };
    let tail = || StreamAction::Tail {
        path: log.to_str().unwrap().into(),
        sudo: false,
    };
    let search = |content, regex, query: &str| StreamAction::Search {
        path: root.to_str().unwrap().into(),
        content,
        regex,
        sensitive: false,
        query: query.into(),
        include: "*.txt".into(),
        exclude: String::new(),
    };
    let seen = |id: &str, value: &str| {
        let ok = c.events.wait_until(Duration::from_secs(8), |events| {
            events.iter().any(|(name, p)| {
                name == "exec:stream" && p["id"] == id && p.to_string().contains(value)
            })
        });
        assert!(
            ok,
            "missing {id} {value}: {:?}",
            c.events
                .log
                .lock()
                .unwrap()
                .iter()
                .filter(|(n, _)| n == "exec:stream")
                .collect::<Vec<_>>()
        );
    };
    start("tail", tail()).unwrap();
    seen("tail", "INFO first");
    c.input("echo healthy\r");
    assert!(c.terminal_contains("healthy", Duration::from_secs(3)));
    start("glob", search(false, false, "APP*.txt")).unwrap();
    seen("glob", "app's : log.txt");
    start("regex", search(false, true, "app.*txt")).unwrap();
    seen("regex", "app's : log.txt");
    start("content", search(true, true, "info (first|other)")).unwrap();
    seen("content", "INFO first");
    seen("content", "\"done\":true");
    fs::write(root.join("many.txt"), "matches\n".repeat(1200)).unwrap();
    start("capped", search(true, false, "matches")).unwrap();
    seen("capped", "\"limited\":true");
    let hits: usize = c
        .events
        .log
        .lock()
        .unwrap()
        .iter()
        .filter(|(n, p)| n == "exec:stream" && p["id"] == "capped")
        .filter_map(|(_, p)| p["rows"].as_array().map(Vec::len))
        .sum();
    assert_eq!(hits, 1000);
    let rotated = root.join("old");
    fs::rename(&log, rotated).unwrap();
    fs::write(&log, "WARN rotated\n").unwrap();
    seen("tail", "WARN rotated");
    for id in ["b", "c", "d"] {
        start(id, tail()).unwrap();
    }
    assert!(start("full", tail()).is_err());
    c.tx().send(Cmd::StopStream { id: "tail".into() }).unwrap();
    seen("tail", "\"done\":true");
    start("again", tail()).unwrap();
    assert!(c.list(&root).is_ok());
    c.close_and_wait();
}

#[test]
fn pane_move_verifies_chunks_and_refuses_changed_sources_and_merge_links() {
    use super::FileAction;
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let (_wd, root) = work_dir();
    let file = root.join("source");
    let path = file.to_str().unwrap().to_owned();
    fs::write(&file, b"hello").unwrap();
    let mtime = c.stat(&[&file]).unwrap()[0].as_ref().unwrap().mtime;
    let run = |action| c.ask(|reply| Cmd::File { action, reply });
    let check = run(FileAction::Check {
        path: path.clone(),
        size: 5,
        mtime,
        offset: 0,
    })
    .unwrap();
    assert_eq!(
        check,
        crate::panes::check_chunk(fs::File::open(&file).unwrap(), 0, 5).unwrap()
    );
    let remove = |size| {
        run(FileAction::RemoveMoved {
            path: path.clone(),
            size,
            mtime,
            directory: false,
        })
    };
    assert!(remove(4).is_err());
    assert!(file.exists());
    remove(5).unwrap();
    assert!(!file.exists());

    let src = root.join("src");
    let dst = root.join("dst");
    let outside = root.join("outside");
    fs::create_dir_all(src.join("folder")).unwrap();
    fs::write(src.join("folder/test"), b"test").unwrap();
    fs::create_dir(&dst).unwrap();
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, dst.join("folder")).unwrap();
    for id in [
        c.upload(&src, &dst, ConflictPolicy::Overwrite),
        c.download(&src, &dst, ConflictPolicy::Overwrite),
    ] {
        assert!(!c.finish(&id)["error"].is_null());
        assert!(!outside.join("test").exists());
    }
    c.close_and_wait();
}

#[test]
fn collected_results_and_read_only_git_on_loopback() {
    use super::streams::GitRead;
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let c = sshd.quick(&known);
    let run = |id: &str, action| {
        c.ask(|reply| Cmd::Stream {
            id: id.into(),
            action,
            reply,
        })
        .unwrap();
        assert!(c.events.wait_until(Duration::from_secs(8), |log| log
            .iter()
            .any(|(_, p)| p["id"] == id && p["done"] == true)));
        let log = c.events.log.lock().unwrap();
        let result = &log
            .iter()
            .find(|(_, p)| p["id"] == id && p["done"] == true)
            .unwrap()
            .1;
        assert!(result["error"].is_null(), "{result}");
        result["result"].clone()
    };
    let packet = run(
        "exit",
        StreamAction::Run {
            text: "printf 'hello world'; printf diagnostic >&2; exit 7".into(),
        },
    );
    assert_eq!(packet["stdout"], "hello world");
    assert_eq!(packet["stderr"], "diagnostic");
    assert_eq!(packet["status"], 7);
    let (_tmp, dir) = work_dir();
    if Command::new("git")
        .args(["init", "-q"])
        .current_dir(&dir)
        .status()
        .is_ok_and(|r| r.success())
    {
        fs::write(dir.join("test file"), "before").unwrap();
        assert!(Command::new("git")
            .args(["add", "test file"])
            .current_dir(&dir)
            .status()
            .unwrap()
            .success());
        fs::write(dir.join("test file"), "after").unwrap();
        let git = |read| StreamAction::Git {
            path: dir.to_str().unwrap().to_string(),
            read,
        };
        let status = run("status", git(GitRead::Status));
        assert_eq!(status["status"], 0, "{status}");
        assert!(status["stdout"].as_str().unwrap().contains("test file\0"));
        let diff = run(
            "diff",
            git(GitRead::Diff {
                file: "test file".into(),
                staged: false,
            }),
        );
        assert!(
            diff["stdout"].as_str().unwrap().contains("+after"),
            "{diff}"
        );
    }
    c.close_and_wait();
}

#[test]
fn encrypted_managed_key_authenticates_on_loopback() {
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let keys = tempfile::tempdir().unwrap();
    let passphrase = "disposable passphrase";
    crate::keys::run(
        keys.path(),
        crate::keys::KeyAction::Create {
            name: "demo".into(),
            algorithm: "ed25519".into(),
            comment: "loopback".into(),
            import: None,
            passphrase: passphrase.into(),
        },
    )
    .unwrap();
    fs::copy(
        keys.path().join("id_demo.pub"),
        sshd.path("authorized_keys"),
    )
    .unwrap();
    let host = sshd.host_for(&keys.path().join("id_demo"));
    sshd.connect(&known, &host, Some(passphrase), None, Timeouts::default())
        .unwrap()
        .close_and_wait();
}

#[test]
fn isolated_ssh_agent_login() {
    struct Agent(Child);
    impl Drop for Agent {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let sshd = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&sshd);
    let tmp = tempfile::Builder::new()
        .prefix("agent")
        .tempdir_in("/tmp")
        .unwrap();
    let socket = tmp.path().join("sock");
    let Ok(child) = Command::new("ssh-agent")
        .args(["-D", "-a"])
        .arg(&socket)
        .stdout(Stdio::null())
        .spawn()
    else {
        return;
    };
    let _agent = Agent(child);
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(socket.exists());
    let mut host = sshd.host();
    host.auth = "agent".into();
    host.agent_socket = Some(socket.to_str().unwrap().to_owned());
    let key = host.key_path.take().unwrap();
    assert!(sshd
        .connect(&known, &host, None, None, Timeouts::default())
        .is_err());
    assert!(Command::new("ssh-add")
        .env("SSH_AUTH_SOCK", &socket)
        .arg(key)
        .status()
        .unwrap()
        .success());
    let c = sshd
        .connect(&known, &host, None, None, Timeouts::default())
        .unwrap();
    c.close_and_wait();
}

#[test]
fn relay_regular_file_across_two_sessions() {
    let server = sshd_or_skip!(ServerOptions::default());
    let (_kd, known) = trusted_known(&server);
    let a = server.quick(&known);
    let b = server.quick(&known);
    let (_dir, root) = work_dir();
    let src = root.join("original");
    let dst = root.join("copy");
    let bytes = vec![81; 1024 * 1024 + 123];
    fs::write(&src, &bytes).unwrap();
    let meta = src.metadata().unwrap();
    let relay = |size, policy| {
        let task_id = uuid::Uuid::new_v4().to_string();
        b.tx()
            .send(Cmd::Relay {
                source: a.tx().clone(),
                file: RelayFile {
                    path: src.to_str().unwrap().into(),
                    size,
                    mtime: meta
                        .modified()
                        .unwrap()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap()
                        .as_secs(),
                },
                remote: dst.to_str().unwrap().into(),
                task_id: task_id.clone(),
                policy,
            })
            .unwrap();
        b.finish(&task_id)
    };
    let result = relay(meta.len(), ConflictPolicy::Strict);
    assert!(result["error"].is_null(), "{result}");
    assert_eq!(result["total"], meta.len());
    assert_eq!(fs::read(&dst).unwrap(), bytes);
    fs::write(&dst, b"keep").unwrap();
    assert!(!relay(meta.len() + 1, ConflictPolicy::Overwrite)["error"].is_null());
    assert_eq!(fs::read(&dst).unwrap(), b"keep");
    a.close_and_wait();
    b.close_and_wait();
}
