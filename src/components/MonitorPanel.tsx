import { useMemo, useState } from "react";
import { Activity, ArrowDown, ArrowDownLeft, ArrowLeft, ArrowUp, ArrowUpRight, Clock3, Cpu, HardDrive, ListTree, MemoryStick, Network } from "lucide-react";
import { AppButton } from "./AppButton";
import { GlassSelect } from "./liquid-glass/glass-select";
import { useDesktopMenu } from "./useDesktopMenu";
import { useStore, emptyMonitor, type MonitorState } from "../store";
import type { ProcInfo } from "../types";
import { fmtSize, sessionTitle } from "../util";

export function Sparkline({ data, max = 100, color, id }: {
  data: number[];
  max?: number;
  color: string;
  id: string;
}) {
  const points = data.map((v, i) => {
    const x = i * 100 / Math.max(1, data.length - 1);
    const y = 31 - Math.min(1, Math.max(0, v / max)) * 30;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  const line = points.length >= 2 ? `M${points.join(" L")}` : "";
  return (
    <svg className="spark" aria-hidden="true" viewBox="0 0 100 32" preserveAspectRatio="none">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={color} stopOpacity="0.24" />
          <stop offset="1" stopColor={color} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      {line && <>
        <path d={line + " L100,32 L0,32 Z"} fill={`url(#${id})`} />
        <path d={line} fill="none" stroke={color} strokeWidth="1.7" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </>}
    </svg>
  );
}

export function fmtUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m} min`;
}

const size = (bytes: number) => bytes === 0 ? "0 B" : fmtSize(bytes);
export const rate = (bytes: number) => size(Math.round(bytes)) + "/s";

export function NetworkChart({ history, compact = false }: { history: MonitorState; compact?: boolean }) {
  // Both lines share one scale so their heights reflect the ratio of the two rates.
  const peak = Math.max(2, ...history.rxHist, ...history.txHist);
  const max = 2 ** Math.ceil(Math.log2(peak));
  const prefix = compact ? "side" : "full";
  return (
    <div className="traffic-chart">
      {!compact && <div className="traffic-scale">
        <span>{rate(max)}</span><span>{rate(max / 2)}</span><span>0</span>
      </div>}
      <div className="traffic-lines">
        <Sparkline data={history.rxHist} max={max} color="var(--download)" id={prefix + "-rx"} />
        <Sparkline data={history.txHist} max={max} color="var(--upload)" id={prefix + "-tx"} />
      </div>
    </div>
  );
}

const columns = [
  ["name", "Name"], ["pid", "PID"], ["cpu", "CPU"], ["mem", "Memory"],
] as const;

function Processes({ rows }: { rows: ProcInfo[] }) {
  const [sort, setSort] = useState<{ key: keyof ProcInfo; desc: boolean }>({ key: "cpu", desc: true });
  const { key, desc } = sort;
  const ordered = [...rows].sort((a, b) => (desc ? -1 : 1) *
    (key === "name" ? a.name.localeCompare(b.name) : a[key] - b[key]));
  return (
    <section className="mon-card mon-procs">
      <h3><ListTree /> Top processes</h3>
      <table className="proc-table" aria-label="Top processes">
        <thead>
          <tr>{columns.map(([field, label]) => (
            <th key={field} scope="col" aria-sort={key === field ? desc ? "descending" : "ascending" : undefined}>
              <button type="button" onClick={() => setSort({ key: field, desc: key === field ? !desc : field !== "name" })}>
                {label}{key === field && (desc ? <ArrowDown /> : <ArrowUp />)}
              </button>
            </th>
          ))}</tr>
        </thead>
        <tbody>
          {!rows.length && <tr><td colSpan={4} className="proc-empty">No process data from server</td></tr>}
          {ordered.map(p => (
            <tr key={p.pid}>
              <td className="proc-name" title={p.name}>{p.name}</td>
              <td>{p.pid}</td>
              <td className={`num ${p.cpu >= 100 ? "hot" : p.cpu >= 30 ? "warm" : ""}`}>{p.cpu.toFixed(1)}%</td>
              <td>{p.mem.toFixed(1)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default function MonitorPanel() {
  const { sessions, activeId, monitor, setActive, setView } = useStore();
  const { menu, setMenu } = useDesktopMenu<boolean>(false);
  const remote = useMemo(() => sessions.filter(s => !s.local)
    .map(s => ({ value: s.id, label: sessionTitle(sessions, s) })), [sessions]);
  const active = sessions.find(s => s.id === activeId);
  if (!active) return <div className="mon-empty">Connect to a host to view live monitoring</div>;

  const m = monitor[active.hostId] ?? emptyMonitor();
  const st = m.stats;
  const diskPct = st?.disk_total ? st.disk_used / st.disk_total * 100 : 0;
  return (
    <div className="mon-wrap">
      <div className="mon-dashboard">
        <header className="mon-header">
          <div className="mon-identity">
            <h2><span className={`dot ${active.connected ? "on" : ""}`} />
              <span className="mon-host" title={active.title}>{active.title}</span>
            </h2>
            {st && <div className="mon-meta">
              {st.os && <span className="mon-os" title={st.os}>{st.os}</span>}
              <span title="Uptime"><Clock3 /> Up {fmtUptime(st.uptime)}</span>
              <span title="Load averages over 1, 5 and 15 minutes"><Activity /> Load {st.load1.toFixed(2)} / {st.load5.toFixed(2)} / {st.load15.toFixed(2)}</span>
            </div>}
          </div>
          <div className="mon-actions">
            {remote.length > 1 && (
              <GlassSelect
                className="glass-ui compact-select mon-select"
                label="Monitored session"
                hideLabel
                open={menu}
                onOpenChange={setMenu}
                value={active.id}
                options={remote}
                onValueChange={id => { if (id) setActive(id, "monitor"); }}
              />
            )}
            <AppButton className="mon-back" onClick={() => setView("terminal")}>
              <ArrowLeft size={16} /> Back to terminal
            </AppButton>
          </div>
        </header>
        {m.error && <div className="mon-error" role="status">{m.error}</div>}
        {!st && !m.error && <div className="mon-empty">Collecting…</div>}
        {st && <>
          <div className="mon-metrics">
            <section className="mon-card mon-cpu">
              <h3><Cpu /> CPU</h3>
              <strong>{st.cpu.toFixed(1)}%</strong>
              <Sparkline data={m.cpuHist} color="var(--cpu-color)" id="monitor-cpu" />
            </section>
            <section className="mon-card mon-memory">
              <h3><MemoryStick /> Memory</h3>
              <strong>{size(st.mem_used)} <small>of {fmtSize(st.mem_total)}</small></strong>
              <Sparkline data={m.memHist} color="var(--memory-color)" id="monitor-memory" />
            </section>
            <section className="mon-card mon-disk">
              <h3><HardDrive /> Disk <span>/</span></h3>
              {st.disk_total > 0 ? <>
                <strong>{size(st.disk_total - st.disk_used)} <small>free</small></strong>
                <div className="disk-detail">
                  <div className="disk-meter"><div style={{width: Math.min(diskPct, 100) + "%"}} /></div>
                  <div><span>{diskPct.toFixed(0)}% used</span><span>{fmtSize(st.disk_total)} total</span></div>
                </div>
              </> : <strong>—</strong>}
            </section>
          </div>
          <div className="mon-details">
            <section className="mon-card mon-traffic">
              <h3><Network /> Network</h3>
              <div className="traffic-rates">
                <div><span><ArrowDownLeft /> Download</span><b>{rate(st.rx_rate)}</b></div>
                <div><span><ArrowUpRight /> Upload</span><b>{rate(st.tx_rate)}</b></div>
              </div>
              <NetworkChart history={m} />
            </section>
            <Processes rows={st.procs} />
          </div>
        </>}
      </div>
    </div>
  );
}
