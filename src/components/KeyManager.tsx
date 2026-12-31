import { FormSelect } from "./FormSelect";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useState, useEffect, useRef } from "react";
import { useStore } from "../store";
import { sessionTitle } from "../util";
import { collect } from "../streams";
import { errorMessage } from "../errors";
import { Copy, FileInput, KeyRound, LockKeyhole, Plus, Upload, X } from "lucide-react";
import { GlassButton } from "./liquid-glass/glass-button";
import "./keys.css";

type Key = { name: string; path: string; public: string; fingerprint: string };
const list = () => invoke<Key[]>("managed_keys", { action: { kind: "list" } });
export function ManagedKeyPicker({ choose }: { choose: (path: string) => void }) {
  const [items, set] = useState<Key[]>([]);
  useEffect(() => {
    void list()
      .then(set)
      .catch(() => {});
  }, []);
  if (!items.length) return null;
  return (
    <FormSelect label="Managed SSH key" hideLabel value={null} placeholder="Use a managed key…"
      options={items.map(k => ({value:k.path, label:k.name}))} onChange={choose} />
  );
}

export default function KeyManager() {
  const { activeId, sessions, hosts, showToast } = useStore();
  const [keys, setKeys] = useState<Key[]>([]);
  const [name, setName] = useState("");
  const [algorithm, setAlg] = useState("ed25519");
  const [comment, setComment] = useState("");
  const [file, setFile] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [review, reviewKey] = useState<Key>();
  const controller = useRef<AbortController | null>(null);
  const servers = sessions.filter((s) => s.connected && !s.local);
  const [sid, setSid] = useState(servers.find((s) => s.id === activeId)?.id ?? servers[0]?.id ?? "");
  const target = servers.find((s) => s.id === sid);
  const host = hosts.find((h) => h.id === target?.hostId);
  useEffect(() => {
    let mounted = true;
    void list()
      .then((items) => {
        if (mounted) setKeys(items);
      })
      .catch((e) => setError(errorMessage(e)));
    return () => {
      mounted = false;
      controller.current?.abort();
    };
  }, []);
  async function generate() {
    if (!name.trim() || !password || busy) return;
    setBusy(true);
    setError("");
    setPassword("");
    try {
      const items = await invoke<Key[]>("managed_keys", {
        action: { kind: "create", name: name.trim(), algorithm, comment, import: file || null, passphrase: password },
      });
      setKeys(items);
      setName("");
      setFile("");
      setComment("");
      showToast("Encrypted key saved locally");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function install() {
    if (!review || !target || !host || busy) return;
    setError("");
    setBusy(true);
    const c = new AbortController();
    controller.current = c;
    try {
      const result = await collect(
        sid,
        { kind: "install_key", name: review.name, fingerprint: review.fingerprint },
        c.signal,
      );
      if (result.status !== 0) throw new Error(result.stderr || "Could not install public key");
      showToast(result.stdout.trim());
      reviewKey(undefined);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="key-manager glass-ui">
      {error && <p role="alert">{error}</p>}
      {review ? (
        <article className="key-panel">
          <h2>Install public key on {host ? host.username + "@" + host.host + ":" + host.port : "disconnected session"}?</h2>
          <code>{review.name} · {review.fingerprint}</code>
          <p>This grants the key holder access to that account. The server will append the public key to
            ~/.ssh/authorized_keys and restrict permissions on this file and folder.</p>
          <div className="key-actions">
            <GlassButton disabled={busy} onClick={() => reviewKey(undefined)}>Cancel</GlassButton>
            <GlassButton className="key-primary" material="tinted" disabled={!host || busy} onClick={install}>
              {busy ? "Installing…" : "Confirm installation"}
            </GlassButton>
          </div>
        </article>
      ) : (
        <>
          <section className="key-panel">
            <div className="key-bar">
              <span className="key-emblem"><KeyRound size={21}/></span>
              <h2>{file ? "Import private key" : "Generate a key pair"}</h2>
              <GlassButton size="sm" icon={file ? <X/> : <FileInput/>} iconPosition="start" disabled={busy}
                onClick={async () => {
                  if (file) { setFile(""); setPassword(""); setError(""); return; }
                  try {
                    const path = await open({ multiple: false, title: "Choose an OpenSSH private key" });
                    if (typeof path === "string") {
                      setFile(path);
                      setPassword("");
                      setError("");
                    }
                  } catch (e) { setError(errorMessage(e)); }
                }}>
                {file ? "Cancel import" : "Import key…"}
              </GlassButton>
            </div>
            <div className="key-fields">
              <label>Key name
                <input placeholder="e.g. Work laptop" disabled={busy} value={name} onChange={e => setName(e.target.value)}/>
              </label>
              {file ? <div className="key-file">OpenSSH file<code>{file}</code></div> :
                <FormSelect label="Key algorithm" disabled={busy} value={algorithm} onChange={setAlg}
                  options={[{value:"ed25519",label:"Ed25519"},{value:"rsa",label:"RSA 4096"}]}/>}
              <label>Passphrase
                <input aria-label="Key passphrase" placeholder={file ? "Existing or new passphrase" : "Protect your private key"}
                  type="password" autoComplete="new-password" disabled={busy} value={password} onChange={e => setPassword(e.target.value)}/>
              </label>
              <label>Comment (optional)
                <input aria-label="Key comment" placeholder="e.g. developer@example.com" disabled={busy}
                  value={comment} onChange={e => setComment(e.target.value)}/>
              </label>
            </div>
            {file && <p>Enter the existing passphrase, or choose one for an unencrypted key.</p>}
            <div className="key-bar key-save">
              <LockKeyhole size={15}/><p>Private keys are encrypted on this device.</p>
              <GlassButton icon={file ? <FileInput/> : <Plus/>} iconPosition="start" material="tinted" className="key-primary"
                onClick={generate} disabled={busy || !password || !name.trim()}>
                {busy ? "Saving…" : file ? "Import encrypted copy" : "Generate key"}
              </GlassButton>
            </div>
          </section>
          <section className="key-library">
            <div className="key-bar">
              <h2>Managed keys <small>{keys.length}</small></h2>
              {!!keys.length && !!servers.length && (
                <FormSelect label="Installation target" value={sid} onChange={setSid}
                  options={servers.map(s => ({value:s.id,label:sessionTitle(sessions,s)}))} />
              )}
            </div>
            {!keys.length ? <div className="key-empty">
              <KeyRound size={24}/><strong>No managed keys yet</strong>
              <p>Generate or import a key here, then select it under Private Key in the connection editor.</p>
            </div> : !servers.length && <p>Connect to a server to install a public key.</p>}
            {keys.map(k => (
              <article className="key-panel key-record" key={k.name}>
                <div className="key-bar"><strong>{k.name}</strong><small>{k.public.split(" ")[0]}</small></div>
                <code>{k.fingerprint}</code>
                <p>{k.path}</p>
                <div className="key-actions">
                  <GlassButton size="sm" icon={<Copy/>} iconPosition="start" onClick={() =>
                    invoke("plugin:clipboard-manager|write_text", { text: k.public })
                      .then(() => showToast("Public key copied"))
                      .catch(e => setError(errorMessage(e)))}>
                    Copy public key
                  </GlassButton>
                  <GlassButton size="sm" icon={<Upload/>} iconPosition="start" disabled={!host || busy}
                    onClick={() => { setError(""); reviewKey(k); }}>
                    Install on server…
                  </GlassButton>
                </div>
              </article>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
