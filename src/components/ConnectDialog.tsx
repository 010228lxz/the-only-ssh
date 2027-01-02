import { GlassPopover, GlassPopoverContent, GlassPopoverTitle, GlassPopoverTrigger } from "./liquid-glass/glass-popover";
import { chosenIcon, hostIcon, StylePicker, saveStyle, useStyles, type ProfileStyle } from "./ProfileStyle";
import { ConfigImport } from "./ConfigImport";
import { ManagedKeyPicker } from "./KeyManager";
import { revealConnection } from "./connectionSweep";
import { AppButton } from "./AppButton";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import { ChevronRight, Eye, EyeOff, FolderOpen, KeyRound, LockKeyhole, Pencil, Server, SlidersHorizontal, X } from "lucide-react";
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
import { DEFAULT_GROUP } from "../util";
import type { Host, SshConfigEntry, SshConfigWarning } from "../types";

class FieldError extends Error {}

const EMPTY: Host = {
  id: "",
  name: "",
  group: DEFAULT_GROUP,
  host: "",
  port: 22,
  username: "",
  auth: "password",
  key_path: null,
  save_password: false,
};

const authentication = [
  { value: "password", label: "Password", icon: <LockKeyhole /> },
  { value: "key", label: "Private Key", icon: <KeyRound /> },
  { value: "agent", label: "Agent", icon: <Server /> },
  { value:"interactive", label:"Interactive", icon:<LockKeyhole/> },
] as const;

export default function ConnectDialog({covered}:{covered:boolean}) {
  const { dialog, closeDialog, saveHost, connect, hosts } = useStore();
  const waiting = useStore(s => !!s.connecting);
  const [style, setStyle] = useState<ProfileStyle>({});
  const [form, setForm] = useState<Host>(dialog?.host ?? EMPTY);
  const [password, setPassword] = useState("");
  const [action, setAction] = useState<"save" | "saved" | "connect" | null>(null);
  const busy = action !== null;
  const saved = action === "saved";
  const pending = busy && !saved;
  const enterAction = useRef<HTMLButtonElement>(null);
  // Enter can fire again before `busy` has re-rendered, so a ref blocks overlapping submits
  const submitting = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<{field: string; message: string}>();
  const importFocus = useRef<"name" | "back" | null>(null);
  const [cfgEntries, setCfgEntries] = useState<SshConfigEntry[]>([]);
  const [cfgWarnings, setCfgWarnings] = useState<SshConfigWarning[]>([]);
  const [cfgOpen, setCfgOpen] = useState(!!dialog?.importConfig);
  const [saveQuick, setSaveQuick] = useState(false);
  const [showSecret, setShowSecret] = useState(false);

  useEffect(() => {
    setCfgOpen(!!dialog?.importConfig);
    setCfgEntries([]);
    setCfgWarnings([]);
    if (dialog?.mode !== "new" || dialog.quick) return;
    let active = true;
    api.readSshConfig().then(result => {
      if (!active) return;
      setCfgEntries(result.entries);
      setCfgWarnings(result.warnings);
    }).catch(reason => {
      if (active) setCfgWarnings([{ file: "~/.ssh/config", line: null, message: errorMessage(reason) }]);
    });
    return () => { active = false; };
  }, [dialog]);

  useLayoutEffect(() => {
    setSaveQuick(false);
    setStyle(useStyles.getState()["host:" + dialog?.host?.id] ?? {});
    if (dialog?.host) {
      setForm(dialog.host);
    } else {
      setForm(EMPTY);
    }
    setPassword("");
    setShowSecret(false);
    setError(null);
    setInvalid(undefined);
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
    if (cfgOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (!pending && !submitting.current && !e.defaultPrevented && !e.isComposing && e.key === "Escape") closeDialog();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDialog, pending, cfgOpen]);

  useEffect(() => {
    if (cfgOpen || !importFocus.current) return;
    document.querySelector<HTMLElement>(importFocus.current === "name" ? ".profile-name input" : ".cfg-toggle")?.focus();
    importFocus.current = null;
  }, [cfgOpen]);

  useEffect(() => {
    if (!invalid || busy || cfgOpen) return;
    const input = document.getElementById(invalid.field);
    input?.focus();
    input?.closest(".field")?.scrollIntoView({ block: "nearest" });
  }, [invalid, busy, cfgOpen]);

  if (!dialog) return null;
  const authMode = dialog.mode === "auth";
  const editing = dialog.mode === "edit";
  const ProfileIcon = chosenIcon(style) ?? hostIcon(form.name);
  const temporary = dialog.quick && !saveQuick;
  const connectLabel = authMode ? "Connect" : temporary ? "Connect once" : "Save and Connect";

  const set = <K extends keyof Host>(k: K, v: Host[K]) => setForm((f) => ({ ...f, [k]: v }));

  const route = form.jump_ids ?? [];
  const jumpHosts = hosts.filter(h => h.id !== form.id && !route.includes(h.id));
  if (cfgOpen && dialog.mode === "new") {
    return <ConfigImport entries={cfgEntries} warnings={cfgWarnings}
      dirty={form !== EMPTY || !!password}
      back={() => { if(dialog.importConfig && form===EMPTY) return closeDialog(); importFocus.current = "back"; setCfgOpen(false); }}
      pick={profile => {
        setForm(profile);
        setPassword("");
        setShowSecret(false);
        setError(null);
        setInvalid(undefined);
        importFocus.current = "name";
        setCfgOpen(false);
      }}/>;
  }

  const fail = (field: string, message: string): never => {
    setInvalid({ field, message });
    throw new FieldError(message);
  };
  const validation = (id: string) => ({
    id,
    "aria-invalid": invalid?.field === id || undefined,
    "aria-describedby": invalid?.field === id ? "field-error" : undefined,
  });
  const hint = (id: string) => invalid?.field === id &&
    <small id="field-error" role="alert">{invalid.message}</small>;

  const submitFailed = (reason: unknown) => {
    if (reason instanceof FieldError) return;
    // connect() may have moved to a host-key or credential prompt, or
    // already supplied the detailed diagnostic shown by ConnectionError.
    const current = useStore.getState();
    if (current.dialog === dialog && !current.connectionError) setError(errorMessage(reason));
  };

  const submit = async (saveOnly: boolean) => {
    if (submitting.current || busy) throw new Error("Wait for the previous request to finish.");
    submitting.current = true;
    setInvalid(undefined);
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
      if (!password) fail("connection-secret", form.auth === "key" ? "Enter the key passphrase" : "Enter the password");
      if (dialog.targetId) {
        return connect(dialog.targetId, dialog.targetPassword, {
          ...dialog.options, reveal: revealConnection, hopPasswords: { ...dialog.options?.hopPasswords, [form.id]: password }
        });
      }
      return connect(form.id, password, { ...dialog.options, reveal: revealConnection });
    }
    if (!form.host.trim()) fail("host-address", "Enter the host address");
    if (saveOnly && (!editing || password)) throw new Error("Choose Save and Connect to verify credentials.");
    if (!Number.isInteger(form.port) || form.port < 1 || form.port > 65535) {
      fail("host-port", "Enter a port from 1 to 65535");
    }
    if (!form.username.trim()) fail("host-user", "Enter the username");
    if (form.auth === "key" && !form.key_path?.trim()) fail("key-path", "Choose a private key file");
    const groups = [...new Set(hosts.map((h) => h.group))];
    // Only connect_host can store a credential, after successful authentication.
    const draft = {...form, host:form.host.trim(), username:form.username.trim(),
      ...(form.auth==="agent" || form.auth==="interactive" ? {save_password:false,key_path:null} : {agent_socket:null}),
      group: form.group.trim() || groups[0] || DEFAULT_GROUP};
    if (temporary) {
      const profile = {...draft, id:"@quick-"+crypto.randomUUID(), name:draft.name.trim()||draft.host,
        save_password:false,auto_reconnect:false};
      return connect(profile.id,password || undefined,{temporary:profile,reuse:false,reveal:revealConnection});
    }
    const profile = await saveHost(dialog.quick ? {...draft,id:""} : draft);
    if (!authMode && !saveStyle("host:" + profile.id, style)) useStore.getState().showToast("Could not save host appearance");
    if (saveOnly) return true;
    return connect(profile.id, password || undefined, { reuse: false, ...dialog.options, reveal: revealConnection });
  };

  const pickKey = async () => {
    const p = await openDialog({ multiple: false, title: "Choose a private key file" });
    if (p && typeof p === "string") { setInvalid(undefined); set("key_path", p); }
  };

  const keyAuth = form.auth === "key";
  const secretLabel = keyAuth ? "Passphrase" : "Password";
  const chooseAuth = (auth: Host["auth"]) => {
    if (busy || form.auth === auth) return;
    setInvalid(undefined);
    setForm(f=>({...f,auth,mfa:false,save_password:false}));
    setPassword("");
    setShowSecret(false);
    setError(null);
  };
  const credential = (
    <div className="field">
      <label htmlFor="connection-secret">{secretLabel}</label>
      <div className="key-row">
        <input {...validation("connection-secret")} data-glass-skip="" type={showSecret && !busy ? "text" : "password"}
          value={password} autoComplete="off" autoFocus={authMode}
          placeholder={authMode ? (keyAuth ? "Enter the key passphrase" : "Enter the password")
            : keyAuth ? "Optional" : editing ? "Optional when saving the profile" : "Enter password"}
          onChange={e => setPassword(e.target.value)} />
        <AppButton className="icon-btn" title={(showSecret ? "Hide " : "Show ") + secretLabel.toLowerCase()}
          onClick={() => setShowSecret(!showSecret)}>
          {showSecret ? <EyeOff size={18} /> : <Eye size={18} />}
        </AppButton>
      </div>
      {hint("connection-secret")}
    </div>
  );

  return (
    <div className="modal-mask connection-mask" inert={covered} onMouseDown={e => !pending && e.target === e.currentTarget && closeDialog()}>
      <section className="modal liquid-surface connection-sheet" data-mode={dialog.mode}
        role="dialog" aria-modal="true" aria-labelledby="connection-title" onPointerMove={followRim}
        onKeyDown={e => {
          // The jump-host search handles Enter in its own menu.
          if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.closest(".field")
              && !e.defaultPrevented && !e.nativeEvent.isComposing) {
            e.preventDefault();
            // Editing with Enter saves the profile without opening a terminal.
            if (editing && password) {
              e.currentTarget.querySelector<HTMLButtonElement>("[data-connect-trigger]")?.focus();
            } else if (!e.repeat) enterAction.current?.click();
          }
        }}>
        <header className="connection-heading">
          {authMode || temporary ? <span className="connection-symbol">{authMode ? <LockKeyhole /> : <Server />}</span> :
            <span className="glass-ui profile-anchor">
              <GlassPopover>
                <GlassPopoverTrigger className="profile-trigger" data-color={style.color} disabled={busy}
                  aria-label="Change icon and colour" title="Change icon and colour">
                  <ProfileIcon /><span className="profile-pencil"><Pencil /></span>
                </GlassPopoverTrigger>
                <GlassPopoverContent className="profile-popup" align="start" sideOffset={8}>
                  <GlassPopoverTitle>Connection appearance</GlassPopoverTitle>
                  <StylePicker value={style} change={setStyle} disabled={busy}/>
                </GlassPopoverContent>
              </GlassPopover>
            </span>}
          <div>
            <h2 id="connection-title">{authMode ? `Connect to "${form.name}"` : editing ? "Edit Connection" : dialog.quick ? "Quick Connect" : "New Connection"}</h2>
            {authMode ? <p>{dialog.targetId && <strong>Jump host · </strong>}{form.username}@{form.host}:{form.port}</p>
              : editing && <p>{form.username}@{form.host}:{form.port}</p>}
          </div>
          <AppButton aria-label="Close connection editor" className="glass-close" disabled={pending} onClick={closeDialog}>
            <X size={19} />
          </AppButton>
        </header>
        <div className="connection-scroll" onFocusCapture={event => {
          // WKWebView can focus a field below the pinned action row without revealing it.
          if (event.target.id === "connection-secret" && !authMode) {
            event.currentTarget.querySelector(".connection-switch")?.scrollIntoView({ block: "nearest" });
          }
          if (!event.target.closest("[data-glass-popup]")) event.target.scrollIntoView({ block: "nearest" });
        }}>
          <fieldset disabled={busy} onChange={e => {
            if (invalid && e.target instanceof HTMLInputElement && e.target.id === invalid.field) setInvalid(undefined);
          }}>
            {dialog.mode === "new" && !dialog.quick && (cfgEntries.length > 0 || cfgWarnings.length > 0) && (
              <AppButton className="cfg-toggle" onClick={() => { setShowSecret(false); setCfgOpen(true); }}>
                <Server size={16}/> Import from ~/.ssh/config <span>{cfgEntries.length ? `${cfgEntries.length} ${cfgEntries.length === 1 ? "host" : "hosts"}` : "View warnings"}</span><ChevronRight size={16}/>
              </AppButton>
            )}

            {authMode ? credential : <>
              {dialog.quick && <div className="glass-ui connection-switch"><Switch labelSide="left" label="Save as a host" checked={saveQuick} onChange={setSaveQuick} disabled={busy} color="#16976e"/></div>}
              <div className="connection-fields">
                {!temporary && <><label className="field profile-name">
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
                </label></>}
                <div className="field profile-host">
                  <label htmlFor="host-address">Host</label>
                  <input {...validation("host-address")} value={form.host} placeholder="IP or domain name" autoFocus={!editing}
                    spellCheck={false} onChange={e => set("host", e.target.value)} />
                  {hint("host-address")}
                </div>
                <div className="field profile-port">
                  <label htmlFor="host-port">Port</label>
                  <input {...validation("host-port")} type="number" min={1} max={65535} value={form.port || ""}
                    onChange={e => set("port", Number(e.target.value))} />
                  {hint("host-port")}
                </div>
                <div className="field profile-user">
                  <label htmlFor="host-user">Username</label>
                  <input {...validation("host-user")} value={form.username} placeholder="Your SSH username" autoComplete="off" spellCheck={false}
                    onChange={e => set("username", e.target.value)} />
                  {hint("host-user")}
                </div>
              </div>

              <div className="auth-heading glass-ui" inert={busy}>
                <h3>Authentication</h3>
                <GlassTabs aria-label="Authentication method" className="auth-choice" size="lg" surface="hybrid"
                  options={authentication} value={form.auth} onValueChange={chooseAuth} />
              </div>
              {form.auth === "interactive" ? <p className="secret-hint">Keyboard-interactive sign-in. Answer the server’s password and verification prompts after host verification. Responses are never saved.</p> : form.auth === "agent" ? <div className="field">
                <label htmlFor="agent-socket">SSH agent socket (optional)</label>
                <input id="agent-socket" value={form.agent_socket ?? ""} placeholder="System agent or 1Password socket path"
                  spellCheck={false} onChange={e=>set("agent_socket", e.target.value)} />
                <p className="secret-hint">Uses your local SSH agent. Agent forwarding stays off.</p>
              </div> : <>
              <div className="connection-credentials" data-key={keyAuth}>
                {keyAuth && <div className="field">
                  <div className="private-key-heading">
                    <label htmlFor="key-path">Private key</label>
                    <ManagedKeyPicker choose={path => {
                      setInvalid(undefined);
                      set("key_path", path);
                      setPassword("");
                    }} />
                  </div>
                  <div className="key-row">
                    <input {...validation("key-path")} value={form.key_path ?? ""} autoComplete="off" spellCheck={false}
                      placeholder="Path to a private key file" onChange={e => set("key_path", e.target.value)} />
                    <AppButton className="icon-btn" title="Choose private key" onClick={pickKey}><FolderOpen size={18} /></AppButton>
                  </div>
                  {hint("key-path")}
                </div>}
                {credential}
              </div>
              {!temporary && !form.mfa && <div className="glass-ui connection-switch">
                <Switch labelSide="left" label={`Remember ${secretLabel.toLowerCase()} in the system credential store`}
                  checked={form.save_password} onChange={next => set("save_password", next)} disabled={busy} color="#16976e" />
              </div>}
              </>}
              {form.auth !== "interactive" && <div className="glass-ui connection-switch">
                <Switch labelSide="left" label="Continue with keyboard-interactive MFA" checked={!!form.mfa} disabled={busy}
                  onChange={mfa=>setForm(f=>({...f,mfa,save_password:false}))} color="#16976e"/>
              </div>}
              {form.mfa && <p className="secret-hint">If the server requests another step after sign-in, you’ll see its prompts here. Saving this profile disables remembered credentials.</p>}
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
                  <span>Connection options{form.production && " · Production"}{route.length ? ` · ${route.length} jump host${route.length > 1 ? "s" : ""}` : ""}</span>
                  <ChevronRight size={18} />
                </summary>
                <div className="connection-switch">
                  <Switch labelSide="left" label="Production · confirm multi-host actions" checked={!!form.production}
                    onChange={next => set("production", next)} disabled={busy} color="#c05b24"/>
                </div>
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
                {!temporary && <div className="connection-switch">
                  <Switch labelSide="left" label="Reconnect after network loss" checked={!!form.auto_reconnect} disabled={busy}
                    onChange={next => set("auto_reconnect", next)} color="#16976e" />
                </div>}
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
            <GlassButton size="md" className="cancel-connection" disabled={busy && !waiting}
              onClick={waiting ? useStore.getState().stopWaiting : closeDialog}>
              {waiting ? "Stop Waiting" : "Cancel"}
            </GlassButton>
            {editing && <GlassButton ref={enterAction} size="md" className="save-changes" aria-label={saved ? "Saved" : action === "save" ? "Saving…" : "Save Changes"} aria-live="polite"
              data-saved={saved || undefined} disabled={!!password || (busy && action !== "save")}
              onClick={() => submit(true).catch(submitFailed)}>
              {saved ? "Saved" : action === "save" ? "Saving…" : <>Save Changes {!password && <kbd aria-hidden="true">↵</kbd>}</>}
            </GlassButton>}
            <GlassActionButton ref={editing ? undefined : enterAction} joined size="md" material="tinted" className="connection-primary"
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
