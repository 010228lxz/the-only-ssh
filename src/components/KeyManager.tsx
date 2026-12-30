import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useState, useEffect, useRef } from "react";
import { useStore } from "../store";
import { sessionTitle } from "../util";
import { collect } from "../streams";
import { errorMessage } from "../errors";
import { AppButton } from "./AppButton";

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
    <select aria-label="Managed SSH key" value="" onChange={(e) => choose(e.target.value)}>
      <option value="" disabled>
        Use a managed key…
      </option>
      {items.map((k) => (
        <option key={k.path} value={k.path}>
          {k.name}
        </option>
      ))}
    </select>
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
    if (!name || !password || busy) return;
    setBusy(true);
    setError("");
    setPassword("");
    try {
      const items = await invoke<Key[]>("managed_keys", {
        action: { kind: "create", name, algorithm, comment, import: file || null, passphrase: password },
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
    <div className="work-stack">
      {error && <p role="alert">{error}</p>}
      {review ? (
        <article className="work-stack">
          <strong>
            Install public key on{" "}
            {host ? host.username + "@" + host.host + ":" + host.port : "disconnected session"}?
          </strong>
          <code>
            {review.name} · {review.fingerprint}
          </code>
          <p>
            This grants the holder of this key access to that account. The server will append the public key to
            ~/.ssh/authorized_keys and restrict permissions on this file and folder.
          </p>
          <div className="work-line">
            <AppButton className="btn-ghost" disabled={busy} onClick={() => reviewKey(undefined)}>
              Cancel
            </AppButton>
            <AppButton className="btn-primary" disabled={!host || busy} onClick={install}>
              Confirm installation
            </AppButton>
          </div>
        </article>
      ) : (
        <>
          <p>
            Generate a key or import an OpenSSH private key. Managed keys are stored as encrypted local files.
            Choose one under Private Key when editing a connection.
          </p>
          <div className="work-line">
            <input
              placeholder="Key name"
              aria-label="Key name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            {!file && (
              <select value={algorithm} aria-label="Key algorithm" onChange={(e) => setAlg(e.target.value)}>
                <option value="ed25519">Ed25519</option>
                <option value="rsa">RSA 4096</option>
              </select>
            )}
            <AppButton
              className="btn-ghost"
              onClick={async () => {
                setPassword("");
                if (file) return setFile("");
                try {
                  const f = await open({ multiple: false, title: "Choose an OpenSSH private key" });
                  if (typeof f === "string") setFile(f);
                } catch (e) {
                  setError(errorMessage(e));
                }
              }}
            >
              {file ? "Cancel import" : "Import key…"}
            </AppButton>
          </div>
          {file && <small>{file} · Enter the existing passphrase, or choose one for an unencrypted key.</small>}
          <div className="work-line">
            <input
              aria-label="Key comment"
              placeholder="Comment (optional)"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            <input
              aria-label="Key passphrase"
              placeholder="Passphrase"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <AppButton className="btn-primary" onClick={generate} disabled={busy || !password || !name}>
              {busy ? "Saving…" : file ? "Import encrypted copy" : "Generate key"}
            </AppButton>
          </div>
          {keys.length > 0 && (
            <div className="work-line">
              <strong>Managed keys</strong>
              {servers.length > 0 && (
                <select value={sid} aria-label="Installation target" onChange={(e) => setSid(e.target.value)}>
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {sessionTitle(sessions, s)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          {keys.map((k) => (
            <article className="work-stack" key={k.name}>
              <div className="work-line">
                <strong>
                  {k.name} · {k.public.split(" ")[0]}
                </strong>
                <AppButton
                  className="btn-mini"
                  onClick={() =>
                    invoke("plugin:clipboard-manager|write_text", { text: k.public })
                      .then(() => showToast("Public key copied"))
                      .catch((e) => setError(errorMessage(e)))
                  }
                >
                  Copy public key
                </AppButton>
                <AppButton
                  className="btn-mini"
                  disabled={!host || busy}
                  onClick={() => {
                    setError("");
                    reviewKey(k);
                  }}
                >
                  Install on server…
                </AppButton>
              </div>
              <code>{k.fingerprint}</code>
              <small>{k.path}</small>
            </article>
          ))}
        </>
      )}
    </div>
  );
}
