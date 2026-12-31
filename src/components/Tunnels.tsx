import { AppButton } from "./AppButton";
import { GlassSelect } from "./liquid-glass/glass-select";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Pencil, Trash2 } from "lucide-react";
import { useStore } from "../store";
import {
  deleteProfile, listenerOwner, saveProfile, startProfile, tunnelAction, useTunnels,
  type Forward, type TunnelProfile,
} from "../tunnelProfiles";
import "./tunnels.css";

const forwardingModes = [
  { value: "local", label: "Local" },
  { value: "remote", label: "Remote" },
  { value: "dynamic", label: "Dynamic · SOCKS5" },
] satisfies { value: Forward["mode"]; label: string }[];

function description(f: Forward) {
  if (f.mode === "dynamic") return `SOCKS5 · 127.0.0.1:${f.port}`;
  const host = f.host.includes(":") && !f.host.startsWith("[") ? `[${f.host}]` : f.host;
  return `${f.mode === "remote" ? "Remote" : "Local"} · 127.0.0.1:${f.port} → ${host}:${f.target_port}`;
}

export default function Tunnels({ sid }: { sid: string }) {
  const { channels, profiles } = useTunnels();
  const current = channels[sid];
  const [mode, setMode] = useState<Forward["mode"]>("local");
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState("8080");
  const [target, setTarget] = useState("80");
  const [name, setName] = useState("");
  const [auto, setAuto] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [deleting, setDeleting] = useState<string>();
  const [error, setError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const refresh = () => void tunnelAction(sid, { kind: "list" });
    refresh();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, [sid]);

  if (!current) return null;
  const { rows, pending, failures } = current;
  const busy = !!pending && pending.kind !== "list";
  const saved = profiles.filter(p => p.hostId === current.hostId);
  const remote = mode === "remote";
  const dynamic = mode === "dynamic";
  const spec = { mode, port: Number(port), host: mode === "local" ? host.trim() : "127.0.0.1",
    target_port: dynamic ? 0 : Number(target) };

  function edit(profile?: TunnelProfile) {
    setEditing(profile?.id);
    setDeleting(undefined);
    setError("");
    setName(profile?.name ?? "");
    setAuto(profile?.auto ?? false);
    if (!profile) return;
    setMode(profile.mode);
    setPort(String(profile.port));
    setHost(profile.host);
    setTarget(String(profile.target_port || 80));
    nameInput.current?.focus();
  }

  return <>
    <div className="op-card tunnel-builder" onChangeCapture={() => setError("")}>
      <form className="op-line tunnel-forward" onSubmit={async e => {
        e.preventDefault();
        setError(await tunnelAction(sid, { kind: "start", ...spec }) ?? "");
      }}>
        <GlassSelect className="glass-ui compact-select" label="Forwarding" options={forwardingModes}
          value={mode} onValueChange={next => {
            if (!next) return;
            setMode(next as Forward["mode"]);
            setError("");
          }} />
        <label>
          {remote ? "Remote" : "Local"} port
          <input type="number" min={1} max={65535} required value={port} onChange={e => setPort(e.target.value)} />
        </label>
        {!dynamic && <>
          <ArrowRight size={16} />
          <label>
            {remote ? "Local" : "Destination"} host
            <input required disabled={remote} value={remote ? "127.0.0.1" : host} onChange={e => setHost(e.target.value)} />
          </label>
          <label>
            Target port
            <input type="number" min={1} max={65535} required value={target} onChange={e => setTarget(e.target.value)} />
          </label>
        </>}
        <AppButton className="btn-primary" disabled={busy}>Start Tunnel</AppButton>
      </form>
      <small>
        {dynamic
          ? "Connect apps to the local SOCKS5 proxy. Other users on this computer can also use it."
          : remote
            ? "Requests a remote loopback listener. Check the server’s GatewayPorts policy before exposing a local service."
            : "Listen on 127.0.0.1 and reach the destination from the SSH server."}
      </small>
      <form className="op-line tunnel-save" onSubmit={e => {
        e.preventDefault();
        const problem = saveProfile(sid, spec, name, auto, editing);
        if (problem) setError(problem);
        else edit();
      }}>
        <input ref={nameInput} aria-label="Profile name" placeholder="Profile name" maxLength={80} required
          value={name} onChange={e => setName(e.target.value)} />
        <label className="tunnel-check" title="Open this tunnel when you next connect or reconnect to this host">
          <input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} />
          Start on connect
        </label>
        {editing && <AppButton type="button" className="btn-ghost" onClick={() => edit()}>Cancel</AppButton>}
        <AppButton className="btn-ghost" disabled={busy || !current.route}>{editing ? "Update profile" : "Save profile"}</AppButton>
      </form>
      {editing && <small>Changes apply the next time you start this profile.</small>}
    </div>

    {(error || current.listError) && <div className="form-error" role="alert">{error || current.listError}</div>}
    {!!saved.length && <>
      <div className="op-line">
        <b>Saved profiles · {saved.length}</b>
        <small>Saved on this device for this SSH connection</small>
      </div>
      <div className="op-list tunnel-profiles">
        {saved.map(p => {
          const changed = p.route !== current.route;
          const held = !changed && listenerOwner(channels, sid, p);
          const running = held && held.same;
          const problem = changed ? "Host or jump route changed. Save a new profile for this connection."
            : held && !running ? `Port ${p.port} is in use.` : !running && failures[p.id];
          return <div className="op-line" key={p.id}>
            <div>
              <b>{p.name}</b>
              <small>{description(p)}</small>
              {problem && <small className="tunnel-warning">{problem}</small>}
              {deleting === p.id && <small>Delete this profile? Active tunnels will stay open.</small>}
            </div>
            {deleting === p.id ? <>
              <AppButton className="btn-ghost" onClick={() => setDeleting(undefined)}>Cancel</AppButton>
              <AppButton className="btn-mini danger" onClick={() => {
                const problem = deleteProfile(p.id);
                if (!problem && editing === p.id) edit();
                setError(problem);
                setDeleting(undefined);
              }}>Delete</AppButton>
            </> : <>
              {!changed && <>
                <small>{p.auto ? "Start on connect" : "Manual"}</small>
                {running ? <span className="tunnel-running">
                  {held.starting ? "Starting…" : held.owner === sid ? "Active" : "Active in another terminal"}
                </span> : <AppButton className="btn-ghost" disabled={busy || !!held} onClick={async () => {
                  setError("");
                  const result = await startProfile(sid, p);
                  if (result === "" && failures[p.id]) useStore.getState().showToast(`${p.name} started`);
                }}>{failures[p.id] ? "Retry" : "Start"}</AppButton>}
                <AppButton quiet className="icon-btn" title={`Edit ${p.name}`} onClick={() => edit(p)}><Pencil size={15} /></AppButton>
              </>}
              <AppButton quiet className="icon-btn" title={`Delete ${p.name}`} disabled={busy}
                onClick={() => setDeleting(p.id)}><Trash2 size={15} /></AppButton>
            </>}
          </div>;
        })}
      </div>
    </>}
    <div className="op-line">
      <b>Active tunnels · {rows.length}</b>
      <small>Closed when this session ends</small>
    </div>
    <div className="op-list tunnel-active">
      {!rows.length && <p>No active tunnels on this terminal</p>}
      {rows.map(r => <div className="op-line" key={r.id}>
        <div>
          <b>{description(r)}</b>
          <small className={r.error ? "tunnel-warning" : undefined}>{r.error || `${r.clients} connected`}</small>
        </div>
        <AppButton className="btn-ghost" disabled={busy}
          onClick={async () => setError(await tunnelAction(sid, { kind: "stop", id: r.id }) ?? "")}>
          Stop
        </AppButton>
      </div>)}
    </div>
  </>;
}
