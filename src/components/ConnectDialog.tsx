import { ManagedKeyPicker } from "./KeyManager";
import { revealConnection } from "./connectionSweep";
import { AppButton } from "./AppButton";
import { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import { ChevronRight, Eye, EyeOff, FolderOpen, KeyRound, LockKeyhole, Server, SlidersHorizontal, X } from "lucide-react";
import { followRim } from "../liquid";
import { ConnectionError } from "./ConnectionError";
import { GlassButton } from "./liquid-glass/glass-button";
import { GlassActionButton } from "./liquid-glass/glass-action-button";
import { GlassTabs } from "./liquid-glass/glass-tabs";
import { GlassLayer } from "./liquid-glass/glass-layer";
import { GlassSelect } from "./liquid-glass/glass-select";
import { Switch } from "./liquid-glass/controls/Switch";
import "./connectionGlass.css";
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

const authentication = [
  { value: "password", label: "Password", icon: <LockKeyhole /> },
  { value: "key", label: "Private Key", icon: <KeyRound /> },
  { value: "agent", label: "Agent", icon: <Server /> },
] as const;

export default function ConnectDialog() {
  const { dialog, closeDialog, saveHost, connect, hosts, showToast } = useStore();
  const waiting = useStore(s => !!s.connecting);
  const [form, setForm] = useState<Host>(dialog?.host ?? EMPTY);
  const [password, setPassword] = useState("");
  const [action, setAction] = useState<"import" | "save" | "saved" | "connect" | null>(null);
  const busy = action !== null;
  const saved = action === "saved";
  const pending = busy && !saved;
  const enterAction = useRef<HTMLButtonElement>(null);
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
    setAction(null);
  }, [dialog]);

  useEffect(() => {
    if (!saved || !dialog) return;
    const timer = window.setTimeout(() => {
      if (useStore.getState().dialog === dialog) closeDialog();
    }, 1100);
    return () => window.clearTimeout(timer);
  }, [saved, dialog, closeDialog]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!pending && !submitting.current && !e.defaultPrevented && !e.isComposing && e.key === "Escape") closeDialog();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDialog, pending]);

  if (!dialog) return null;
  const authMode = dialog.mode === "auth";
  const editing = dialog.mode === "edit";
  const connectLabel = authMode ? "Connect" : "Save and Connect";

  const set = <K extends keyof Host>(k: K, v: Host[K]) => setForm((f) => ({ ...f, [k]: v }));

  const route = form.jump_ids ?? [];
  const jumpHosts = hosts.filter(h => h.id !== form.id && !route.includes(h.id));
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
    setAction("import");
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
      setAction(null);
    }
  };

  const submitFailed = (reason: unknown) => {
    // connect() may have moved to a host-key or credential prompt, or
    // already supplied the detailed diagnostic shown by ConnectionError.
    const current = useStore.getState();
    if (current.dialog === dialog && !current.connectionError) setError(errorMessage(reason));
  };

  const submit = async (saveOnly: boolean) => {
    if (submitting.current || busy) throw new Error("Wait for the previous request to finish.");
    submitting.current = true;
    setAction(saveOnly ? "save" : "connect");
    setShowSecret(false);
    setError(null);
    useStore.setState({ connectionError: null });
    let completed = false;
    try {
      // The action button treats any resolved promise as success, including
      // false. A declined connection must leave the button ready to retry.
      completed = await submitForm(saveOnly);
      if (!completed) throw new Error("The connection could not be completed.");
    } finally {
      submitting.current = false;
      if (useStore.getState().dialog === dialog) setAction(saveOnly && completed ? "saved" : null);
    }
  };

  const submitForm = async (saveOnly: boolean) => {
    if (authMode) {
      if (!password) throw new Error(form.auth === "key" ? "Enter the key passphrase" : "Enter the password");
      if (dialog.targetId) {
        return connect(dialog.targetId, dialog.targetPassword, {
          ...dialog.options, reveal: revealConnection, hopPasswords: { ...dialog.options?.hopPasswords, [form.id]: password }
        });
      }
      return connect(form.id, password, { ...dialog.options, reveal: revealConnection });
    }
    if (!form.host.trim()) throw new Error("Enter the host address");
    if (saveOnly && (!editing || password)) throw new Error("Choose Save and Connect to verify credentials.");
    if (!Number.isInteger(form.port) || form.port < 1 || form.port > 65535) {
      throw new Error("Enter a port from 1 to 65535");
    }
    if (!form.username.trim()) throw new Error("Enter the username");
    if (form.auth === "key" && !form.key_path?.trim()) throw new Error("Choose a private key file");
    const groups = [...new Set(hosts.map((h) => h.group))];
    // Only connect_host can store a credential, after successful authentication.
    const profile = await saveHost({ ...form, ...(form.auth === "agent" ? {save_password:false,key_path:null} : {agent_socket:null}), group: form.group.trim() || groups[0] || DEFAULT_GROUP });
    if (saveOnly) return true;
    return connect(profile.id, password || undefined, { reuse: false, ...dialog.options, reveal: revealConnection });
  };

  const pickKey = async () => {
    const p = await openDialog({ multiple: false, title: "Choose a private key file" });
    if (p && typeof p === "string") set("key_path", p);
  };

  const keyAuth = form.auth === "key";
  const secretLabel = keyAuth ? "Passphrase" : "Password";
  const chooseAuth = (auth: Host["auth"]) => {
    if (busy || form.auth === auth) return;
    set("auth", auth);
    setPassword("");
    setShowSecret(false);
    setError(null);
  };
  const credential = (
    <div className="field">
      <label htmlFor="connection-secret">{secretLabel}</label>
      <div className="key-row">
        <input id="connection-secret" data-glass-skip="" type={showSecret && !busy ? "text" : "password"}
          value={password} autoComplete="off" autoFocus={authMode}
          placeholder={authMode ? (keyAuth ? "Enter the key passphrase" : "Enter the password")
            : keyAuth ? "Optional" : editing ? "Optional when saving the profile" : "Enter password"}
          onChange={e => setPassword(e.target.value)} />
        <AppButton className="icon-btn" title={(showSecret ? "Hide " : "Show ") + secretLabel.toLowerCase()}
          onClick={() => setShowSecret(!showSecret)}>
          {showSecret ? <EyeOff size={18} /> : <Eye size={18} />}
        </AppButton>
      </div>
    </div>
  );

  return (
    <div className="modal-mask connection-mask" onMouseDown={e => !pending && e.target === e.currentTarget && closeDialog()}>
      <section className="modal liquid-surface connection-sheet" data-mode={dialog.mode}
        role="dialog" aria-modal="true" aria-labelledby="connection-title" onPointerMove={followRim}
        onKeyDown={e => {
          // The jump-host search handles Enter in its own menu.
          if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.closest(".field")
              && !e.defaultPrevented && !e.nativeEvent.isComposing) {
            e.preventDefault();
            // Editing with Enter saves the profile without opening a terminal.
            if (!e.repeat) enterAction.current?.click();
          }
        }}>
        <header className="connection-heading">
          <span className="connection-symbol">{authMode ? <LockKeyhole /> : <Server />}</span>
          <div>
            <h2 id="connection-title">{authMode ? `Connect to "${form.name}"` : editing ? "Edit Connection" : "New Connection"}</h2>
            {authMode ? <p>{dialog.targetId && <strong>Jump host · </strong>}{form.username}@{form.host}:{form.port}</p>
              : editing && dialog.host && <p>{dialog.host.name}</p>}
          </div>
          <AppButton aria-label="Close connection editor" className="glass-close" disabled={pending} onClick={closeDialog}>
            <X size={19} />
          </AppButton>
        </header>
        <div className="connection-scroll" onFocusCapture={event => {
          // WKWebView can focus a field below the pinned action row without revealing it.
          if (!event.target.closest("[data-glass-popup]")) event.target.scrollIntoView({ block: "nearest" });
        }}>
          <fieldset disabled={busy}>
            {dialog.mode === "new" && (cfgEntries.length > 0 || cfgWarnings.length > 0) && (
              <div className="cfg-import">
                <div className="cfg-head">
                  <AppButton quiet className="cfg-toggle" aria-expanded={cfgOpen} onClick={() => setCfgOpen((v) => !v)}>
                    <ChevronRight className={`cfg-arrow ${cfgOpen ? "open" : ""}`} size={16} />
                    Import from ~/.ssh/config ({cfgEntries.length})
                  </AppButton>
                  {cfgEntries.length > 0 && (
                    <AppButton className="btn-mini" onClick={importAll} disabled={busy}>Import All</AppButton>
                  )}
                </div>
                <div className="collapsible" aria-hidden={!cfgOpen} inert={!cfgOpen}><div>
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
                      <AppButton quiet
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
                      </AppButton>
                    ))}
                  </div>
                </div></div>
              </div>
            )}

            {authMode ? credential : <>
              <div className="connection-fields">
                <label className="field profile-name">
                  <span>Name</span>
                  <input value={form.name} autoFocus={editing} placeholder="e.g. prod-web-01"
                    onChange={e => set("name", e.target.value)} />
                </label>
                <label className="field profile-group">
                  <span>Group</span>
                  <input value={form.group} list="group-list" onChange={e => set("group", e.target.value)} />
                  <datalist id="group-list">
                    {[...new Set(hosts.map(h => h.group))].map(g => <option key={g} value={g} />)}
                  </datalist>
                </label>
                <label className="field profile-host">
                  <span>Host</span>
                  <input value={form.host} placeholder="IP or domain name" autoFocus={!editing}
                    spellCheck={false} onChange={e => set("host", e.target.value)} />
                </label>
                <label className="field profile-port">
                  <span>Port</span>
                  <input type="number" min={1} max={65535} value={form.port || ""}
                    onChange={e => set("port", Number(e.target.value))} />
                </label>
                <label className="field profile-user">
                  <span>Username</span>
                  <input value={form.username} autoComplete="off" spellCheck={false}
                    onChange={e => set("username", e.target.value)} />
                </label>
              </div>

              <div className="auth-heading glass-ui" inert={busy}>
                <h3>Authentication</h3>
                <GlassTabs aria-label="Authentication method" className="auth-choice" size="lg" surface="hybrid"
                  options={authentication} value={form.auth} onValueChange={chooseAuth} />
              </div>
              {form.auth === "agent" ? <div className="field">
                <label htmlFor="agent-socket">SSH agent socket (optional)</label>
                <input id="agent-socket" value={form.agent_socket ?? ""} placeholder="System agent or 1Password socket path"
                  spellCheck={false} onChange={e=>set("agent_socket", e.target.value)} />
                <p className="secret-hint">Uses your local SSH agent. Agent forwarding stays off.</p>
              </div> : <>
              <div className="connection-credentials" data-key={keyAuth}>
                {keyAuth && <div className="field">
                  <label htmlFor="key-path">Private key</label>
                  <div className="key-row">
                    <input id="key-path" value={form.key_path ?? ""} autoComplete="off" spellCheck={false}
                      placeholder="Path to a private key file" onChange={e => set("key_path", e.target.value)} />
                    <AppButton className="icon-btn" title="Choose private key" onClick={pickKey}><FolderOpen size={18} /></AppButton>
                  </div>
                  <ManagedKeyPicker choose={path=>{set("key_path",path);setPassword("");}}/>
                </div>}
                {credential}
              </div>
              <div className="glass-ui connection-switch">
                <Switch label={`Remember ${secretLabel.toLowerCase()} in the system credential store`}
                  checked={form.save_password} onChange={next => set("save_password", next)} disabled={busy} color="#16976e" />
              </div>
              </>}
              {editing && password && <p role="status" className="secret-hint">
                Use Save and Connect to verify this {secretLabel.toLowerCase()}, or clear it to save the profile alone.
              </p>}

              <details className="route-options glass-ui" open={!!dialog.host?.jump_ids?.length || undefined} inert={busy}
                onToggle={event => {
                  const options = event.currentTarget;
                  if (options.open && !dialog.host?.jump_ids?.length) options.scrollIntoView({block: "nearest"});
                }}>
                <summary data-glass-host="">
                  <GlassLayer surface="hybrid" pull={false} />
                  <SlidersHorizontal size={18} />
                  <span>Connection options{route.length ? ` · ${route.length} jump host${route.length > 1 ? "s" : ""}` : ""}</span>
                  <ChevronRight size={18} />
                </summary>
                <div className="route-chain">
                  <span>This computer</span>
                  {route.map((id,i) => <span key={id}>→ <AppButton className="btn-mini" title="Remove jump host"
                    onClick={() => set("jump_ids", route.filter((_,j) => i !== j))}>
                    {hosts.find(h => h.id === id)?.name ?? "Missing host"} ×</AppButton></span>)}
                  <span>→ {form.name || form.host || "Destination"}</span>
                </div>
                {route.length < 4 && <GlassSelect label="Add jump host" className="jump-host-choice" value={null}
                  placeholder={jumpHosts.length ? "Choose a saved host" : "No other saved hosts"}
                  search={jumpHosts.length > 6 ? "Search jump hosts" : undefined}
                  disabled={busy || !jumpHosts.length} tempo="quick"
                  options={jumpHosts.map(h => ({ value: h.id, label: `${h.name} · ${h.username}@${h.host}` }))}
                  onValueChange={id => { if (id) set("jump_ids", [...route, id]); }} />}
                <div className="connection-switch">
                  <Switch label="Reconnect after network loss" checked={!!form.auto_reconnect} disabled={busy}
                    onChange={next => set("auto_reconnect", next)} color="#16976e" />
                </div>
                <label className="field"><span>Attach to tmux on login</span>
                  <input placeholder="Optional session name" maxLength={64} value={form.tmux ?? ""} onChange={e => set("tmux",e.target.value || null)} />
                </label>
                <small>Leave blank for a standard shell. Named sessions require tmux on the server.</small>
              </details>
            </>}
          </fieldset>
        </div>

        <footer className="connection-footer">
          <ConnectionError />
          {error && <div role="alert" className="form-error">{error}</div>}
          <div className="glass-ui connection-actions">
            <GlassButton size="lg" className="cancel-connection" disabled={busy && !waiting}
              onClick={waiting ? useStore.getState().stopWaiting : closeDialog}>
              {waiting ? "Stop Waiting" : "Cancel"}
            </GlassButton>
            {editing && <GlassButton ref={enterAction} size="lg" className="save-changes" aria-live="polite"
              data-saved={saved || undefined} disabled={!!password || (busy && action !== "save")}
              onClick={() => submit(true).catch(submitFailed)}>
              {saved ? "Saved" : action === "save" ? "Saving…" : "Save Changes"}
            </GlassButton>}
            <GlassActionButton ref={editing ? undefined : enterAction} size="lg" material="tinted" className="connection-primary"
              resetKey={dialog} aria-label={connectLabel} data-connect-trigger=""
              disabled={busy && action !== "connect"}
              onAction={() => submit(false)} onActionError={submitFailed} pendingLabel="Connecting…">
              {connectLabel}
            </GlassActionButton>
          </div>
        </footer>
      </section>
    </div>
  );
}
