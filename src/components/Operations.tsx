import { AppButton } from "./AppButton";
import CommandHistory from "./CommandHistory";
import GitInspector from "./GitInspector";
import { GlassSelect } from "./liquid-glass/glass-select";
import { GlassTabs } from "./liquid-glass/glass-tabs";
import { useEffect, useState, useRef } from "react";
import { Bell, GitBranch, History, Box, Cable, FileText, RefreshCw, Settings2, X } from "lucide-react";
import { useStore } from "../store";
import { errorMessage } from "../errors";
import { useAlerts, metrics, readings, type Metric } from "../alerts";
import DesktopAlerts from "./DesktopAlerts";
import type { SessionInfo } from "../types";
import { sessionTitle } from "../util";
import { serverCommand, type AdminTab } from "../admin";
import LogViewer from "./LogViewer";
import PanelScroll from "./PanelScroll";
import Tunnels from "./Tunnels";

const pages = { Git: GitBranch, History, Tunnels: Cable, Docker: Box, Services: Settings2, Alerts: Bell };
type Page = keyof typeof pages;
const sections = (Object.keys(pages) as Page[]).map(value => {
  const Icon = pages[value];
  return { value, label: value, icon: <Icon />, "aria-label": value };
});

export default function Operations({ sid, page = "Tunnels", embedded = false }: {
  sid: string; page?: Page; embedded?: boolean;
}) {
  const [tab, setTab] = useState(page);
  const [target, setTarget] = useState(sid);
  const navigation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!embedded) navigation.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus({ preventScroll: true });
  }, [embedded]);
  const { sessions, openTool, hosts } = useStore();
  const item = sessions.find(s => s.id === target);
  const host = hosts.find(h => h.id === item?.hostId);
  const available = sessions.filter(s => s.connected && (!s.local || tab === "History"));
  return (
    <section className={embedded ? "library-tools ops" : "modal ops"} role={embedded ? "region" : "dialog"}
      aria-label="Server Tools" aria-modal={embedded ? undefined : true}>
      {embedded ? <header className="library-heading glass-ui">
        <h1>Server Tools</h1>
        {!!available.length && <GlassSelect label="Session" hideLabel className="library-select" placeholder="Choose session"
          value={available.some(s => s.id === target) ? target : null}
          options={available.map(s => ({ value: s.id, label: sessionTitle(sessions, s) }))}
          onValueChange={id => { if (id) setTarget(id); }} />}
        <AppButton className="icon-btn" title="Close server tools" onClick={() => useStore.getState().setView("terminal")}>
          <X size={18} />
        </AppButton>
      </header> : <header className="op-line">
        <div>
          <h2>Server Tools</h2>
          <small>{item && sessionTitle(sessions, item)} {host && ` · ${host.username}@${host.host}:${host.port}`}</small>
        </div>
        <AppButton className="icon-btn" title="Close server tools" onClick={() => openTool(null)}>
          <X size={18} />
        </AppButton>
      </header>}
      <div className="glass-ui" ref={navigation}>
        <GlassTabs aria-label="Server tools sections" size="lg" surface="hybrid" className="op-tabs"
          options={sections} value={tab} onValueChange={setTab} />
      </div>
      <PanelScroll className="op-content" key={tab + ":" + target}>
        {tab === "History" ? (
          <div className="productivity"><CommandHistory key={item?.connected ? target : ""} session={item?.connected ? item : undefined} /></div>
        ) : !item?.connected || item.local ? (
          <div className="library-prompt">
            {embedded && available.length ? "Choose a connected SSH session" : "Open an SSH terminal"} to use {tab}.
            {!available.length && <AppButton className="btn-ghost" onClick={() => useStore.getState().showLibrary("hosts")}>Choose host</AppButton>}
          </div>
        ) : tab === "Git" ? (
          <div className="productivity"><GitInspector session={item} /></div>
        ) : tab === "Alerts" ? (
          <Alerts session={item} />
        ) : tab === "Tunnels" ? (
          <Tunnels sid={target} />
        ) : (
          <Manager sid={target} tab={tab} />
        )}
      </PanelScroll>
    </section>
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
function Manager({ sid, tab }: { sid: string; tab: AdminTab }) {
  const docker = tab === "Docker";
  const [rows, setRows] = useState<Entry[]>([]);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [logs, setLogs] = useState<Entry>();
  const [confirm, setConfirm] = useState<{ row: Entry; verb: string }>();
  const running = useRef(false);
  const mounted = useRef(true);
  async function run(operation = "list", row?: Entry) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setConfirm(undefined);
    const command = (op: string) => serverCommand(sid, tab, op, row?.id ?? "", () => mounted.current);
    try {
      if (operation !== "list") await command(operation);
      const output = await command("list");
      const parsed = parse(output, docker);
      if (!parsed.length && output.trim()) throw new Error(output.slice(0, 300));
      setRows(parsed);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    void run();
    return () => { mounted.current = false; };
  }, [sid]);
  const visible = rows.filter((r) =>
    [r.name, r.id, r.state, r.detail].join(" ").toLowerCase().includes(filter.toLowerCase()),
  );
  if (logs) return <LogViewer sid={sid} tab={tab} entry={logs} back={() => setLogs(undefined)} />;
  return (
    <>
      <div className="op-line">
        <input
          type="search"
          value={filter}
          placeholder={docker ? "Filter containers" : "Filter systemd services"}
          onChange={(e) => setFilter(e.target.value)}
        />
        <AppButton className="icon-btn" title="Refresh list" disabled={busy} onClick={() => run()}>
          <RefreshCw size={16} />
        </AppButton>
      </div>
      {error && <div className="form-error">{error}</div>}
      {confirm && (
        <div className="op-card op-line">
          <b>
            Confirm {confirm.verb} of {confirm.row.name} on {useStore.getState().sessions.find(s => s.id === sid)?.title}?
          </b>
          <AppButton className="btn-ghost" onClick={() => setConfirm(undefined)}>
            Cancel
          </AppButton>
          <AppButton className="btn-primary" onClick={() => run(confirm.verb.toLowerCase(), confirm.row)}>
            Confirm {confirm.verb}
          </AppButton>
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
              <AppButton quiet
                disabled={busy}
                className="btn-ghost logs-action"
                title={`View logs for ${r.name}`}
                onClick={() => { setConfirm(undefined); setLogs(r); }}
              >
                <FileText size={16} /> Logs
              </AppButton>
              {[up ? "Stop" : "Start", "Restart"].map((verb) => (
                <AppButton quiet
                  key={verb}
                  disabled={busy}
                  className="btn-ghost"
                  onClick={() => setConfirm({ row: r, verb })}
                >
                  {verb}
                </AppButton>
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
          <div className="op-line" key={m}>
            <label className="metric-toggle">
              <input type="checkbox" aria-label={"Enable " + m + " alert"} checked={draft[m] !== undefined}
                onChange={event => {
                  setDraft({ ...draft, [m]: event.target.checked ? limits[hostId]?.[m] ?? 85 : undefined });
                  setMessage("Unsaved changes");
                }}/>
              <b>{m}</b>
            </label>
            <span>{values[m] != null ? `${values[m]?.toFixed(1)}% in use` : "Waiting for data"}</span>
            <input
              type="number"
              min={1}
              max={100}
              aria-label={m + " threshold"}
              value={draft[m] ?? ""}
              placeholder="Off"
              onChange={(e) => {
                setMessage("Unsaved changes");
                setDraft({ ...draft, [m]: e.target.value ? Number(e.target.value) : undefined });
              }}
            />
            %
          </div>
        ))}
        <div className="op-line">
          <small>{message || "Use 1–100%. Uncheck an alert to turn it off."}</small>
          <AppButton className="btn-primary">Save Alerts</AppButton>
        </div>
      </form>
      <DesktopAlerts host={hostId} />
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
