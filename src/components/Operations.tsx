import { useEffect, useState, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Bell, Box, Cable, FileText, RefreshCw, Settings2, X } from "lucide-react";
import { useStore } from "../store";
import { errorMessage } from "../errors";
import { useAlerts, metrics, readings, type Metric } from "../alerts";
import type { SessionInfo } from "../types";
import { sessionTitle } from "../util";

const pages = { Tunnels: Cable, Docker: Box, Services: Settings2, Alerts: Bell };
type Page = keyof typeof pages;
export default function Operations({ sid, page = "Tunnels" }: { sid: string; page?: Page }) {
  const [tab, setTab] = useState(page);
  const { sessions, openTool, hosts } = useStore();
  const item = sessions.find((s) => s.id === sid);
  const host = hosts.find((h) => h.id === item?.hostId);
  return (
    <section className="modal ops" role="dialog" aria-label="Server Tools">
      <header className="op-line">
        <div>
          <h2>Server Tools</h2>
          <small>
            {item && sessionTitle(sessions, item)} {host && ` · ${host.username}@${host.host}:${host.port}`}
          </small>
        </div>
        <button className="icon-btn" title="Close server tools" onClick={() => openTool(null)}>
          <X size={18} />
        </button>
      </header>
      {item?.connected && !item.local ? (
        <>
          <div className="op-tabs">
            {(Object.keys(pages) as Page[]).map((name) => {
              const Icon = pages[name];
              return (
                <button key={name} aria-pressed={name === tab} onClick={() => setTab(name)}>
                  <Icon size={16} />
                  {name}
                </button>
              );
            })}
          </div>
          {tab === "Alerts" ? (
            <Alerts session={item} />
          ) : tab === "Tunnels" ? (
            <Tunnels sid={sid} />
          ) : (
            <Manager key={tab} sid={sid} tab={tab} />
          )}
        </>
      ) : (
        <p>This session has ended. Reopen Server Tools from a connected terminal.</p>
      )}
    </section>
  );
}

type Tunnel = {
  id: string;
  mode: "local" | "remote" | "dynamic";
  port: number;
  host: string;
  target_port: number;
  clients: number;
  error?: string;
};
function Tunnels({ sid }: { sid: string }) {
  const [mode, setMode] = useState<Tunnel["mode"]>("local");
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState("8080");
  const [target, setTarget] = useState("80");
  const [rows, setRows] = useState<Tunnel[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(0);
  async function request(action: Record<string, unknown>) {
    if (inFlight.current && action.kind === "list") return;
    const seq = ++inFlight.current;
    if (action.kind !== "list") {
      setBusy(true);
      setError("");
    }
    try {
      const data = await invoke<Tunnel[]>("tunnel", { sessionId: sid, action });
      if (seq === inFlight.current) setRows(data);
    } catch (e) {
      if (seq === inFlight.current) setError(errorMessage(e));
    } finally {
      if (seq === inFlight.current) {
        inFlight.current = 0;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    void request({ kind: "list" });
    const id = setInterval(() => void request({ kind: "list" }), 3000);
    return () => clearInterval(id);
  }, [sid]);
  const remote = mode === "remote";
  const dynamic = mode === "dynamic";
  return (
    <>
      <form
        className="op-card"
        onSubmit={(e) => {
          e.preventDefault();
          void request({
            kind: "start",
            mode,
            port: Number(port),
            host: mode === "local" ? host.trim() : "127.0.0.1",
            target_port: dynamic ? 0 : Number(target),
          });
        }}
      >
        <div className="op-line">
          <label>
            Forwarding
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value as Tunnel["mode"]);
                setError("");
              }}
            >
              <option value="local">Local</option>
              <option value="remote">Remote</option>
              <option value="dynamic">Dynamic · SOCKS5</option>
            </select>
          </label>
          <label>
            {remote ? "Remote" : "Local"} port
            <input
              type="number"
              min={1}
              max={65535}
              required
              value={port}
              onChange={(e) => setPort(e.target.value)}
            />
          </label>
          {!dynamic && (
            <>
              <ArrowRight size={16} />
              <label>
                {remote ? "Local" : "Destination"} host
                <input
                  required
                  disabled={remote}
                  value={remote ? "127.0.0.1" : host}
                  onChange={(e) => setHost(e.target.value)}
                />
              </label>
              <label>
                Port
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                />
              </label>
            </>
          )}
          <button className="btn-primary" disabled={busy}>
            Start Tunnel
          </button>
        </div>
        <small>
          {dynamic
            ? "Connect apps to the local SOCKS5 proxy. Other users on this computer can also use it."
            : remote
              ? "Requests a remote loopback listener. Check the server’s GatewayPorts policy before exposing a local service."
              : "Listen on 127.0.0.1 and reach the destination from the SSH server."}
        </small>
      </form>
      {error && <div className="form-error">{error}</div>}
      <div className="op-line">
        <b>Active tunnels · {rows.length}</b>
        <small>Closed when this session ends</small>
      </div>
      <div className="op-list">
        {!rows.length && <p>No active tunnels on this terminal</p>}
        {rows.map((r) => (
          <div className="op-line" key={r.id}>
            <div>
              <b>
                {r.mode === "dynamic" ? "SOCKS5" : r.mode === "remote" ? "Remote" : "Local"} · 127.0.0.1:{r.port}
              </b>
              {r.mode !== "dynamic" && (
                <>
                  {" "}
                  → {r.host}:{r.target_port}
                </>
              )}
              <small>{r.error || `${r.clients} connected`}</small>
            </div>
            <button className="btn-ghost" disabled={busy} onClick={() => request({ kind: "stop", id: r.id })}>
              Stop
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

type Entry = { id: string; name: string; state: string; detail: string };
function parse(text: string, docker: boolean): Entry[] {
  return text
    .trim()
    .split("\n")
    .flatMap((line) => {
      if (docker) {
        const [id, name, detail, state] = line.split("\t");
        return state && /^[a-f0-9]{12,64}$/i.test(id) ? [{ id, name, detail, state }] : [];
      }
      const [id, , active, sub, ...rest] = line.trim().split(/\s+/);
      return sub && id.endsWith(".service")
        ? [{ id, name: id, detail: rest.join(" "), state: active + " · " + sub }]
        : [];
    });
}
function Manager({ sid, tab }: { sid: string; tab: "Docker" | "Services" }) {
  const docker = tab === "Docker";
  const [rows, setRows] = useState<Entry[]>([]);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [logs, setLogs] = useState<{ name: string; text: string }>();
  const [confirm, setConfirm] = useState<{ row: Entry; verb: string }>();
  const running = useRef(false);
  async function run(operation = "list", row?: Entry) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setConfirm(undefined);
    const command = (op: string) =>
      invoke<string>("admin", {
        sessionId: sid,
        action: { scope: tab.toLowerCase(), operation: op, id: row?.id ?? "" },
      });
    try {
      const result = await command(operation);
      if (operation === "logs" && row) setLogs({ name: row.name, text: result });
      else {
        const output = operation === "list" ? result : await command("list");
        const parsed = parse(output, docker);
        if (!parsed.length && output.trim()) throw new Error(output.slice(0, 300));
        setRows(parsed);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    void run();
  }, [sid]);
  const visible = rows.filter((r) =>
    [r.name, r.id, r.state, r.detail].join(" ").toLowerCase().includes(filter.toLowerCase()),
  );
  if (logs)
    return (
      <>
        <div className="op-line">
          <b>{logs.name} · Last 150 lines</b>
          <button className="btn-ghost" onClick={() => setLogs(undefined)}>
            Back
          </button>
        </div>
        <pre className="op-log">{logs.text || "No log entries"}</pre>
      </>
    );
  return (
    <>
      <div className="op-line">
        <input
          type="search"
          value={filter}
          placeholder={docker ? "Filter containers" : "Filter systemd services"}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button className="icon-btn" title="Refresh list" disabled={busy} onClick={() => run()}>
          <RefreshCw size={16} />
        </button>
      </div>
      {error && <div className="form-error">{error}</div>}
      {confirm && (
        <div className="op-card op-line">
          <b>
            Confirm {confirm.verb} of {confirm.row.name}?
          </b>
          <button className="btn-ghost" onClick={() => setConfirm(undefined)}>
            Cancel
          </button>
          <button className="btn-primary" onClick={() => run(confirm.verb.toLowerCase(), confirm.row)}>
            Confirm {confirm.verb}
          </button>
        </div>
      )}
      <div className="op-list">
        {busy && <p role="status">Waiting for server…</p>}
        {!busy && !error && !visible.length && <p>No matching {docker ? "containers" : "services"}</p>}
        {visible.map((r) => {
          const up = docker ? /^(Up|Restarting)/i.test(r.state) : /^active /.test(r.state);
          return (
            <div className="op-line" key={r.id}>
              <div title={r.id}>
                <b>{r.name}</b>
                <small>{r.detail}</small>
              </div>
              <span className={up ? "op-up" : ""}>{r.state}</span>
              <button
                disabled={busy}
                className="icon-btn"
                title={`View logs for ${r.name}`}
                onClick={() => run("logs", r)}
              >
                <FileText size={16} />
              </button>
              {[up ? "Stop" : "Start", "Restart"].map((verb) => (
                <button
                  key={verb}
                  disabled={busy}
                  className="btn-ghost"
                  onClick={() => setConfirm({ row: r, verb })}
                >
                  {verb}
                </button>
              ))}
            </div>
          );
        })}
      </div>
      <small>Uses the current SSH account. Changes take effect immediately after confirmation.</small>
    </>
  );
}

function Alerts({ session }: { session: SessionInfo }) {
  const { hostId } = session;
  const { limits, save, history } = useAlerts();
  const stats = useStore((s) => s.monitor[hostId]?.stats);
  const values = readings(stats);
  const [draft, setDraft] = useState<Partial<Record<Metric, number>>>(limits[hostId] ?? {});
  const [message, setMessage] = useState("");
  const recent = history.filter((item) => item.host === hostId);
  return (
    <>
      <form
        className="op-card"
        onSubmit={(e) => {
          e.preventDefault();
          try {
            save(hostId, draft);
            setMessage("Saved for this host");
          } catch (e) {
            setMessage(errorMessage(e));
          }
        }}
      >
        {metrics.map((m) => (
          <label className="op-line" key={m}>
            <b>{m}</b>
            <span>{values[m] != null ? `${values[m]?.toFixed(1)}% in use` : "Waiting for data"}</span>
            <input
              type="number"
              min={1}
              max={100}
              aria-label={m + " threshold"}
              value={draft[m] ?? ""}
              placeholder="Off"
              onChange={(e) => {
                setMessage("");
                setDraft({ ...draft, [m]: e.target.value ? Number(e.target.value) : undefined });
              }}
            />
            %
          </label>
        ))}
        <div className="op-line">
          <small>{message || "Set an in-app alert at 1–100%. Clear a field to disable it."}</small>
          <button className="btn-primary">Save Alerts</button>
        </div>
      </form>
      <b>Recent alerts</b>
      <div className="op-list">
        {recent.length ? (
          recent.map((item) => (
            <div key={item.at} className="op-line">
              {item.message}
              <small>{new Date(item.at).toLocaleTimeString()}</small>
            </div>
          ))
        ) : (
          <p>No alerts since opening the app</p>
        )}
      </div>
    </>
  );
}
