import { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import { Eye, EyeOff, FolderOpen } from "lucide-react";
import logo from "../assets/logo.png";
import { ConnectionError } from "./ConnectionError";
import * as api from "../api";
import { errorMessage } from "../errors";
import { DEFAULT_GROUP, hostFromConfig, hostIdentity } from "../util";
import type { Host, SshConfigEntry, SshConfigWarning } from "../types";

const EMPTY: Host = {
  id: "",
  name: "",
  group: DEFAULT_GROUP,
  host: "",
  port: 22,
  username: "root",
  auth: "password",
  key_path: null,
  save_password: true,
};

export default function ConnectDialog() {
  const { dialog, closeDialog, saveHost, connect, hosts, showToast } = useStore();
  const waiting = useStore(s => s.connecting.length > 0);
  const [form, setForm] = useState<Host>(EMPTY);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  // Enter can fire again before `busy` has re-rendered, so a ref blocks overlapping submits
  const submitting = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [cfgEntries, setCfgEntries] = useState<SshConfigEntry[]>([]);
  const [cfgWarnings, setCfgWarnings] = useState<SshConfigWarning[]>([]);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [showSecret, setShowSecret] = useState(false);

  useEffect(() => {
    if (dialog?.mode === "new") {
      api
        .readSshConfig()
        .then((r) => {
          setCfgEntries(r.entries);
          setCfgWarnings(r.warnings);
        })
        .catch(() => {
          setCfgEntries([]);
          setCfgWarnings([]);
        });
      setCfgOpen(false);
    } else {
      setCfgEntries([]);
      setCfgWarnings([]);
    }
  }, [dialog]);

  useEffect(() => {
    if ((dialog?.mode === "edit" || dialog?.mode === "auth") && dialog.host) {
      setForm(dialog.host);
    } else {
      setForm(EMPTY);
    }
    setPassword("");
    setShowSecret(false);
    setError(null);
    setBusy(false);
  }, [dialog]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!submitting.current && e.key === "Escape") closeDialog();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDialog]);

  if (!dialog) return null;
  const authMode = dialog.mode === "auth";

  const set = <K extends keyof Host>(k: K, v: Host[K]) => setForm((f) => ({ ...f, [k]: v }));

  const route = form.jump_ids ?? [];
  const resolve = (e: SshConfigEntry, available: Host[]) => {
    const ids: string[] = [];
    if (e.proxy_jump && e.proxy_jump.toLowerCase() !== "none") {
      for (const ref of e.proxy_jump.split(",")) {
        const matches = available.filter(h => h.name === ref.trim());
        if (matches.length !== 1) return null;
        const hop = matches[0];
        if (!ids.length) ids.push(...(hop.jump_ids ?? []));
        if (hop.jump_ids?.length && ids.join(",") !== hop.jump_ids.join(",")) return null;
        if (ids.includes(hop.id) || ids.length >= 4) return null;
        ids.push(hop.id);
      }
    }
    return { ...hostFromConfig(e, "SSH Config"), jump_ids: ids };
  };
  const isImported = (e: SshConfigEntry) => {
    const profile = resolve(e, hosts);
    return profile && hosts.some(h => hostIdentity(h) === hostIdentity(profile));
  };
  const pickConfig = (e: SshConfigEntry) => {
    const profile = resolve(e, hosts);
    if (!profile) {
      setError(`Save each jump host first using its exact alias (${e.proxy_jump}). The route could not be resolved.`);
      return;
    }
    setError(null);
    setCfgOpen(false);
    setPassword("");
    setForm(f => ({ ...profile, username: e.user ?? f.username, group: f.group }));
  };

  const importAll = async () => {
    const available = [...hosts];
    let pending = [...cfgEntries];
    setBusy(true);
    try {
      while (pending.length) {
        const deferred = [];
        for (const e of pending) {
          const profile = resolve(e, available);
          if (!profile) deferred.push(e);
          else if (!available.some(h => hostIdentity(h) === hostIdentity(profile))) {
            available.push(await saveHost(profile));
          }
        }
        if (deferred.length === pending.length) break;
        pending = deferred;
      }
      const count = available.length - hosts.length;
      showToast(`Imported ${count} host${count === 1 ? "" : "s"}`);
      if (pending.length) setError(`Skipped unresolved jump routes for ${pending.map(e => e.alias).join(", ")}. Save the jump hosts first.`);
      else closeDialog();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (submitting.current || busy) return;
    submitting.current = true;
    try {
      await submitForm();
    } finally {
      submitting.current = false;
    }
  };

  const submitForm = async () => {
    setError(null);
    useStore.setState({ connectionError: null });
    if (authMode) {
      if (!password) {
        setError(form.auth === "key" ? "Enter the key passphrase" : "Enter the password");
        return;
      }
      setBusy(true);
      if (dialog.targetId) {
        await connect(dialog.targetId, dialog.targetPassword, {
          ...dialog.options, hopPasswords: { ...dialog.options?.hopPasswords, [form.id]: password }
        });
      } else await connect(form.id, password, dialog.options);
      setBusy(false);
      return;
    }
    if (!form.host.trim()) { setError("Enter the host address"); return; }
    if (!form.username.trim()) { setError("Enter the username"); return; }
    if (form.auth === "key" && !form.key_path) { setError("Choose a private key file"); return; }
    setBusy(true);
    try {
      const groups = [...new Set(hosts.map((h) => h.group))];
      // The password is not saved here: it is stored in the system credential store only after
      // the server has accepted it (see `connect_host`), so a typo or an untrusted host never
      // leaves a credential behind.
      const saved = await saveHost({ ...form, group: form.group.trim() || groups[0] || DEFAULT_GROUP });
      await connect(saved.id, password || undefined, { reuse: false, ...dialog.options });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const pickKey = async () => {
    const p = await openDialog({ multiple: false, title: "Choose a private key file" });
    if (p && typeof p === "string") set("key_path", p);
  };

  const secretLabel =
    form.auth === "key" ? "Passphrase" : "Password";

  return (
    <div className="modal-mask" onMouseDown={(e) => !busy && e.target === e.currentTarget && closeDialog()}>
      <div className="modal connection-sheet" role="dialog" aria-labelledby="connection-title"
        onKeyDown={e => {
          if (e.key === "Enter" && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}>
        <div className="modal-title" id="connection-title"><img src={logo} alt="" />
          {authMode ? `Connect to "${form.name}"` : dialog.mode === "edit" ? "Edit Connection" : "New Connection"}
        </div>
        {authMode && (
          <div className="modal-sub">
            {dialog.targetId && <strong>Jump host · </strong>}
            {form.auth === "key" ? "Enter the key passphrase for" : "Enter the password for"} {form.username}@{form.host}:{form.port}
          </div>
        )}

        {dialog.mode === "new" && (cfgEntries.length > 0 || cfgWarnings.length > 0) && (
          <div className="cfg-import">
            <div className="cfg-head">
              <button className="cfg-toggle" aria-expanded={cfgOpen} onClick={() => setCfgOpen((v) => !v)}>
                <span className={`cfg-arrow ${cfgOpen ? "open" : ""}`}>›</span>
                Import from ~/.ssh/config ({cfgEntries.length})
              </button>
              {cfgEntries.length > 0 && (
                <button className="btn-mini" onClick={importAll} disabled={busy}>Import All</button>
              )}
            </div>
            <div className="collapsible" aria-hidden={!cfgOpen} ref={node=>node?.toggleAttribute("inert", !cfgOpen)}><div>
            {cfgWarnings.length > 0 && (
              <div className="cfg-warn">
                {cfgWarnings.slice(0, 3).map((w, i) => (
                  <div key={i} title={w.file}>
                    {w.line ? `Line ${w.line}: ` : ""}{w.message}
                  </div>
                ))}
                {cfgWarnings.length > 3 && <div>…and {cfgWarnings.length - 3} more problems</div>}
              </div>
            )}
            <div className="cfg-list">
                {cfgEntries.map((e) => (
                  <button
                    key={e.alias}
                    className={`cfg-item ${isImported(e) ? "imported" : ""}`}
                    onClick={() => pickConfig(e)}
                    title={`${e.user ? e.user + "@" : ""}${e.host_name}:${e.port}${e.identity_file ? `\nPrivate key: ${e.identity_file}` : ""}${e.proxy_jump ? `\nJump host: ${e.proxy_jump}` : ""}`}
                  >
                    <span className="cfg-alias">{e.alias}</span>
                    <span className="cfg-addr">
                      {e.user ? `${e.user}@` : ""}{e.host_name}{e.port !== 22 ? `:${e.port}` : ""}
                    </span>
                    {e.identity_file && <span className="cfg-badge">Key</span>}
                    {e.proxy_jump && <span className="cfg-badge warn">Jump</span>}
                    {isImported(e) && <span className="cfg-badge done">Imported</span>}
                  </button>
                ))}
              </div>
            </div></div>
          </div>
        )}

        {!authMode && (
          <div className="form-grid">
            <label className="field span2">
              <span>Name</span>
              <input value={form.name} placeholder="e.g. prod-web-01 (defaults to the address)" onChange={(e) => set("name", e.target.value)} />
            </label>
            <label className="field">
              <span>Host</span>
              <input value={form.host} placeholder="IP or domain name" onChange={(e) => set("host", e.target.value)} autoFocus />
            </label>
            <label className="field field-port">
              <span>Port</span>
              <input
                type="number"
                value={form.port}
                onChange={(e) => set("port", Math.max(1, Math.min(65535, Number(e.target.value) || 22)))}
              />
            </label>
            <label className="field span2">
              <span>Username</span>
              <input value={form.username} onChange={(e) => set("username", e.target.value)} />
            </label>
            <label className="field span2">
              <span>Group</span>
              <input value={form.group} list="group-list" onChange={(e) => set("group", e.target.value)} />
              <datalist id="group-list">
                {[...new Set(hosts.map((h) => h.group))].map((g) => <option key={g} value={g} />)}
              </datalist>
            </label>
            <label className="field span2 auth-row">
              <span>Authentication</span>
              <div className="seg">
                <button className={form.auth === "password" ? "seg-on" : ""} onClick={() => set("auth", "password")}>Password</button>
                <button className={form.auth === "key" ? "seg-on" : ""} onClick={() => set("auth", "key")}>Private Key</button>
              </div>
            </label>
            {form.auth === "key" && (
              <label className="field span2">
                <span>Private key</span>
                <div className="key-row">
                  <input value={form.key_path ?? ""} placeholder="Path to a private key file" onChange={(e) => set("key_path", e.target.value)} />
                  <button className="icon-btn" title="Choose private key" onClick={pickKey}><FolderOpen size={17} /></button>
                </div>
              </label>
            )}
          </div>
        )}

        <label className="field">
          <span>{secretLabel}</span>
          <div className="key-row"><input
            type={showSecret ? "text" : "password"}
            value={password}
            autoFocus={authMode}
            placeholder={authMode ? (form.auth === "key" ? "Enter the key passphrase" : "Enter the password") : form.auth === "key" ? "Optional" : "Enter password"}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button className="icon-btn" title={showSecret ? "Hide password" : "Show password"} onClick={() => setShowSecret(!showSecret)}>
            {showSecret ? <EyeOff size={17} /> : <Eye size={17} />}
          </button></div>
        </label>

        {!authMode && (
          <label className="check-row">
            <input type="checkbox" checked={form.save_password} onChange={(e) => set("save_password", e.target.checked)} />
            <span>Remember {form.auth === "key" ? "passphrase" : "password"} in the system credential store</span>
          </label>
        )}

        {!authMode && <details className="route-options" open={!!dialog.host?.jump_ids?.length || undefined}>
          <summary>Connection options{route.length ? ` · ${route.length} jump host${route.length > 1 ? "s" : ""}` : ""}</summary>
          <div className="route-chain">
            <span>This computer</span>
            {route.map((id,i) => <span key={id}>→ <button className="btn-mini" title="Remove jump host"
              onClick={() => set("jump_ids", route.filter((_,j) => i !== j))}>
              {hosts.find(h => h.id === id)?.name ?? "Missing host"} ×</button></span>)}
            <span>→ {form.name || form.host || "Destination"}</span>
          </div>
          {route.length < 4 && <select aria-label="Add jump host" value="" onChange={e => set("jump_ids",[...route,e.target.value])}>
            <option value="" disabled>Add jump host…</option>
            {hosts.filter(h => h.id !== form.id && !route.includes(h.id)).map(h =>
              <option key={h.id} value={h.id}>{h.name} · {h.username}@{h.host}</option>)}
          </select>}
          <label className="check-row"><input type="checkbox" checked={!!form.auto_reconnect}
            onChange={e => set("auto_reconnect",e.target.checked)}/>Reconnect after network loss</label>
          <label className="field"><span>Attach to tmux on login</span>
            <input placeholder="Optional session name" maxLength={64} value={form.tmux ?? ""} onChange={e => set("tmux",e.target.value || null)} />
          </label>
          <small>Leave blank for a standard shell. Named sessions require tmux on the server.</small>
        </details>}
        <ConnectionError />
        {error && <div className="form-error">{error}</div>}

        <div className="modal-btns">
          <button className="btn-ghost" onClick={waiting ? useStore.getState().stopWaiting : closeDialog} disabled={busy && !waiting}>
            {waiting ? "Stop Waiting" : "Cancel"}
          </button>
          <button className="btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Connecting…" : authMode ? "Connect" : "Save and Connect"}
          </button>
        </div>
      </div>
    </div>
  );
}
