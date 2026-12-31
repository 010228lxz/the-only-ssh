import { useEffect, useState, useRef } from "react";
import { ArrowUpRight, Bell, SquareTerminal, X } from "lucide-react";
import { AppButton } from "./AppButton";
import { GlassSelect } from "./liquid-glass/glass-select";
import { connectionFrom } from "./connectionSweep";
import { useStore } from "../store";
import { collect, type Result } from "../streams";
import { readings, metrics, useAlerts } from "../alerts";
import { errorMessage } from "../errors";
import type { Host } from "../types";
import "./productivity.css";

type Target = { id: string; host: Host };
const address = (h: Host) => h.username + "@" + h.host + ":" + h.port;
const highRisk =
  /(?:^|[\s;&|/])(sudo|doas|rm|shutdown|reboot|poweroff|halt|mkfs\w*|dd|chmod|chown|kill\w*|truncate|wipefs|format|drop|delete)(?:$|[\s.])|>\s*\/|git\s+(reset|clean)|systemctl\s+(stop|restart)/i;
const hidden = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;

function useGroup(initial = "") {
  const [filter, setGroup] = useState(initial);
  const { hosts, sessions } = useStore();
  const groups = [...new Set(hosts.map(h => h.group))];
  const group = groups.includes(filter) ? filter : "";
  const visible = hosts.filter(h => !group || h.group === group);
  const targets = visible.flatMap(host => {
    const session = sessions.find(s => s.connected && !s.local && s.hostId === host.id);
    return session ? [{ host, id: session.id }] : [];
  });
  return { groups, group, setGroup, visible, targets };
}

function GroupPicker({ data, disabled, onChange }: {
  data: ReturnType<typeof useGroup>; disabled?: boolean; onChange?: () => void;
}) {
  const { group, groups, setGroup, targets, visible } = data;
  return <div className="library-line group-picker glass-ui">
    <GlassSelect label="Host group" className="library-select" hideLabel value={group || null}
      placeholder="All groups" disabled={disabled}
      options={[{ value: "", label: "All groups" }, ...groups.map(g => ({ value: g, label: g }))]}
      onValueChange={value => { setGroup(value ?? ""); onChange?.(); }} />
    <span>{targets.length} of {visible.length} connected</span>
  </div>;
}

export function Dashboard() {
  const data = useGroup();
  const { targets, visible, group } = data;
  const openTool = useStore(s => s.openTool);
  const ids = new Map(targets.map(t => [t.host.id, t.id]));
  return <>
    <header className="library-heading">
      <h1>Dashboard</h1>
      <AppButton className="btn-primary" disabled={!targets.length} onClick={() =>
        openTool({ kind: "run", group, selected: targets.map(t => t.id) })}>
        <SquareTerminal size={17} />Run command
      </AppButton>
    </header>
    <GroupPicker data={data} />
    {!targets.length && <div className="library-prompt">
      {visible.length ? "Connect a host to view metrics and run commands." : "Add a host to start monitoring."}
      <AppButton className="btn-ghost" onClick={() => useStore.getState().showLibrary("hosts")}>Choose host</AppButton>
    </div>}
    {visible.length ? <table className="health-table">
      <thead><tr><th>Host</th>{metrics.map(m => <th key={m}>{m}</th>)}<th>Load 1m</th><th aria-label="Actions" /></tr></thead>
      <tbody>{[...visible].sort((a,b) => Number(ids.has(b.id)) - Number(ids.has(a.id))).map(h =>
        <HealthRow key={h.id} host={h} sid={ids.get(h.id)} />)}</tbody>
    </table> : null}
  </>;
}

function HealthRow({ host: h, sid }: { host: Host; sid?: string }) {
  const { connect, monitor, openTool, setActive } = useStore();
  const stats = sid ? monitor[h.id]?.stats : null;
  const values = readings(stats);
  const limits = useAlerts(s => s.limits[h.id]);
  return <tr>
    <th scope="row" title={address(h)}>
      <div><span className={sid ? "dot on" : "dot"} role="img" aria-label={sid ? "Connected" : "Disconnected"} />
        <span><b>{h.name}</b><small>{h.group} {h.production && <strong className="prod-badge">PROD</strong>}</small>
          {sid && monitor[h.id]?.error && <small role="alert">{monitor[h.id].error}</small>}
        </span>
      </div>
    </th>
    {metrics.map(m => {
      const value = values[m];
      const limit = limits?.[m];
      return <td key={m} className={value != null && limit && value >= limit ? "hot" : ""}>
        {value == null ? "—" : <>{value.toFixed(0)}%
          <div className="usage"><div style={{ width: Math.min(value,100) + "%" }} /></div>
        </>}
      </td>;
    })}
    <td>{stats?.load1.toFixed(2) ?? "—"}</td>
    <td><div>
      {sid && <AppButton quiet className="icon-btn" title={"Alerts for " + h.name}
        onClick={() => openTool({ kind: "operations", page: "Alerts", sid })}><Bell size={16} /></AppButton>}
      <AppButton quiet className="icon-btn" title={(sid ? "Open terminal for " : "Connect to ") + h.name}
        onClick={event => { if (sid) setActive(sid); else void connect(h.id, undefined, connectionFrom(event.currentTarget)); }}>
        <ArrowUpRight size={17} />
      </AppButton>
    </div></td>
  </tr>;
}

export default function RunCommand({ group, selected }: { group?: string; selected?: string[] }) {
  const data = useGroup(group);
  const [chosen, choose] = useState<string[]>(selected ?? []);
  const [busy, setBusy] = useState(false);
  const openTool = useStore(s => s.openTool);
  return <section role="dialog" aria-modal="true" aria-label="Multi-host command" className="modal productivity">
    <header>
      <h2>Multi-host command</h2>
      <AppButton className="icon-btn" title="Close multi-host command" onClick={() => openTool(null)}><X size={18} /></AppButton>
    </header>
    <div className="work-line">
      <GroupPicker data={data} disabled={busy} onChange={() => choose([])} />
      <AppButton className="btn-mini" disabled={busy} onClick={() => choose(data.targets.map(t => t.id))}>Select connected</AppButton>
    </div>
    <div className="work-scroll">
      <Runner targets={data.targets} chosen={chosen} choose={choose} setBusy={setBusy} />
    </div>
  </section>;
}

type Review = { text: string; targets: Target[] };
function Runner({
  targets,
  chosen,
  choose,
  setBusy,
}: {
  targets: Target[];
  chosen: string[];
  choose: (ids: string[]) => void;
  setBusy: (v: boolean) => void;
}) {
  const [text, setText] = useState("");
  const [review, setReview] = useState<Review>();
  const [confirmed, confirmProduction] = useState(false);
  const [accepted, accept] = useState(false);
  const [results, setResults] = useState<Record<string, Result | string>>();
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const selected = targets.filter((t) => chosen.includes(t.id));
  const changed = review?.targets.some(
    (t) => !targets.some((v) => v.id === t.id && v.host.production === t.host.production && address(v.host) === address(t.host)),
  );
  const risky = highRisk.test(text);
  const production = review?.targets.filter(t => t.host.production).length ?? 0;
  const blocked = (production > 0 && !confirmed) || (risky && !accepted);
  async function run() {
    if (!review || changed || controller.current || blocked) return;
    const c = new AbortController();
    controller.current = c;
    setRunning(true);
    setResults({});
    const queue = [...review.targets];
    async function next() {
      while (queue.length) {
        const target = queue.shift()!;
        let output: Result | string;
        try {
          if (!useStore.getState().sessions.some((s) => s.id === target.id && s.connected))
            throw new Error("Disconnected");
          output = await collect(target.id, { kind: "run", text: review!.text }, c.signal);
        } catch (e) {
          output = errorMessage(e);
        }
        setResults((r) => ({ ...r, [target.id]: output }));
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, next));
    controller.current = null;
    setRunning(false);
    setBusy(false);
  }
  return (
    <div className="work-stack">
      {!review && (
        <>
          <p>
            Each host runs one non-interactive shell in its login directory. Results include stdout, stderr and
            exit code.
          </p>
          <input
            autoFocus
            aria-label="Shell command"
            placeholder="Enter a single command"
            className="mono"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {hidden.test(text) && <p role="alert">Remove control characters.</p>}
          {targets.map(({ host, id }) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={chosen.includes(id)}
                onChange={(e) => choose(e.target.checked ? [...chosen, id] : chosen.filter((x) => x !== id))}
              />
              {host.name} · {address(host)} {host.production && <strong className="prod-badge">PROD</strong>}
            </label>
          ))}
          <AppButton
            className="btn-primary"
            disabled={!selected.length || !text.trim() || hidden.test(text)}
            onClick={() => {
              setBusy(true);
              setReview({ text, targets: selected });
              confirmProduction(false);
              accept(false);
            }}
          >
            Review command
          </AppButton>
        </>
      )}
      {review && (
        <>
          <pre>{review.text}</pre>
          {!results && (
            <>
              {review.targets.map((t) => (
                <div key={t.id}>
                  {t.host.name} · {address(t.host)} {t.host.production && <strong className="prod-badge">PROD</strong>}
                </div>
              ))}
              {changed && <p role="alert">Targets changed. Review the current sessions again.</p>}
              {production > 0 && <label className="prod-confirm">
                <input type="checkbox" checked={confirmed} onChange={e => confirmProduction(e.target.checked)} />
                I confirm this command on {production} production {production === 1 ? "host" : "hosts"}.
              </label>}
              {risky && (
                <label className="hot">
                  <input type="checkbox" checked={accepted} onChange={(e) => accept(e.target.checked)} />I
                  understand this command may change or destroy data.
                </label>
              )}
            </>
          )}
          {results && !running && <p role="status">
            {Object.values(results).filter(r => typeof r !== "string" && r.status === 0).length} succeeded · {" "}
            {Object.values(results).filter(r => typeof r === "string" || r.status !== 0).length} failed
          </p>}
          {results && (
            <table>
              <thead>
                <tr>
                  <th>Host</th>
                  <th>Exit</th>
                  <th>Output</th>
                </tr>
              </thead>
              <tbody>
                {review.targets.map((t) => {
                  const r = results[t.id];
                  return (
                    <tr key={t.id}>
                      <td>
                        {t.host.name}
                        <small>{address(t.host)}</small>
                      </td>
                      <td>{!r ? "…" : typeof r === "string" ? "—" : (r.status ?? "—")}</td>
                      <td>
                        {typeof r === "string"
                          ? r
                          : r && (
                              <>
                                {r.stdout && <pre>{r.stdout}</pre>}
                                {r.stderr && <pre className="hot">{r.stderr}</pre>}
                                {r.truncated && "Output limit reached"}
                              </>
                            )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="work-line">
            {running ? (
              <>
                <span>Closing a channel may leave the remote process running.</span>
                <AppButton className="btn-ghost" onClick={() => controller.current?.abort()}>
                  Cancel jobs
                </AppButton>
              </>
            ) : (
              <>
                <AppButton
                  className="btn-ghost"
                  onClick={() => {
                    setReview(undefined);
                    setResults(undefined);
                    setBusy(false);
                  }}
                >
                  {results ? "New command" : "Back"}
                </AppButton>
                {!results && (
                  <AppButton className="btn-primary" disabled={changed || blocked} onClick={run}>
                    Run on {review.targets.length} {review.targets.length === 1 ? "host" : "hosts"}
                  </AppButton>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
