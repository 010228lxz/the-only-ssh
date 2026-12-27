import { AppButton } from "./AppButton";
import { useStore, emptyMonitor } from "../store";
import { fmtSize } from "../util";

export function Sparkline({
  data,
  max,
  color,
  id,
}: {
  data: number[];
  max?: number;
  color: string;
  id: string;
}) {
  const n = Math.max(data.length, 2);
  const hi = max ?? Math.max(1, ...data) * 1.15;
  const pts = data.map((v, i) => {
    const x = (i / (n - 1)) * 100;
    const y = 30 - Math.min(1, v / hi) * 27;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  const line = pts.length >= 2 ? `M${pts.join(" L")}` : "";
  const area = pts.length >= 2 ? `${line} L100,32 L0,32 Z` : "";
  return (
    <svg className="spark" viewBox="0 0 100 32" preserveAspectRatio="none">
      <defs>
        <linearGradient id={`g-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {area && <path d={area} fill={`url(#g-${id})`} />}
      {line && <path d={line} fill="none" stroke={color} strokeWidth="1.4" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

export function Ring({ percent, color = "#0a84ff" }: { percent: number; color?: string }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  return (
    <svg className="ring" viewBox="0 0 64 64">
      <circle className="ring-track" cx="32" cy="32" r={r} fill="none" strokeWidth="6" />
      <circle
        cx="32"
        cy="32"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={`${(percent / 100) * c} ${c}`}
        transform="rotate(-90 32 32)"
        style={{ transition: "stroke-dasharray 0.4s ease" }}
      />
      <text x="32" y="36" textAnchor="middle" className="ring-text">
        {Math.round(percent)}%
      </text>
    </svg>
  );
}

function fmtUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m} min`;
}

export default function MonitorPanel() {
  const { sessions, activeId, monitor, setActive, setView } = useStore();
  const remote = sessions.filter(s => !s.local);
  const active = sessions.find((s) => s.id === activeId) ?? null;
  const m = (active ? monitor[active.hostId] : null) ?? emptyMonitor();

  if (!active) {
    return <div className="mon-card mon-empty">Connect to a host to view live monitoring</div>;
  }

  const st = m.stats;
  const memPct = st && st.mem_total ? (st.mem_used / st.mem_total) * 100 : 0;
  const diskPct = st && st.disk_total ? (st.disk_used / st.disk_total) * 100 : 0;

  return (
    <div className="mon-wrap">
      <div className="mon-header">
        <div className="mon-title">
          <span className={`dot ${active.connected ? "on" : ""}`} />
          <span className="mon-host">{active.title}</span>
          {st?.os && <span className="mon-os">{st.os}</span>}
        </div>
        <div className="mon-meta">
          <AppButton className="btn-mini mon-back" onClick={() => setView("terminal")}>‹ Back to terminal</AppButton>
          {st && (
            <>
              <span>Uptime {fmtUptime(st.uptime)}</span>
              <span>Load {st.load1.toFixed(2)} / {st.load5.toFixed(2)} / {st.load15.toFixed(2)}</span>
            </>
          )}
          {remote.length > 1 && (
            <select
              className="mon-select"
              value={active.id}
              onChange={(e) => setActive(e.target.value, "monitor")}
            >
              {remote.map((s) => (
                <option key={s.id} value={s.id}>{s.title}</option>
              ))}
            </select>
          )}
        </div>
      </div>

      {m.error && <div className="mon-error">{m.error}</div>}
      {!st && !m.error && <div className="mon-card mon-empty">Collecting…</div>}

      {st && (
        <>
          <div className="mon-grid">
            <div className="mon-card">
              <div className="mon-card-title">CPU</div>
              <div className="mon-big">{st.cpu.toFixed(1)}<span className="mon-unit">%</span></div>
              <Sparkline data={m.cpuHist} max={100} color="#0a84ff" id="cpu" />
            </div>
            <div className="mon-card">
              <div className="mon-card-title">Memory</div>
              <div className="mon-big">
                {fmtSize(st.mem_used)}<span className="mon-unit"> / {fmtSize(st.mem_total)}</span>
              </div>
              <Sparkline data={m.memHist} max={100} color="#30d158" id="mem" />
            </div>
            <div className="mon-card">
              <div className="mon-card-title">Network</div>
              <div className="mon-net">
                <span className="net-rx">↓ {fmtSize(st.rx_rate)}/s</span>
                <span className="net-tx">↑ {fmtSize(st.tx_rate)}/s</span>
              </div>
              <div className="spark-stack">
                <Sparkline data={m.rxHist} color="#0a84ff" id="rx" />
                <Sparkline data={m.txHist} color="#64d2ff" id="tx" />
              </div>
            </div>
            <div className="mon-card mon-disk">
              <div>
                <div className="mon-card-title">Disk /</div>
                <div className="mon-big">
                  {fmtSize(st.disk_total - st.disk_used)}<span className="mon-unit"> free</span>
                </div>
                <div className="mon-sub">{fmtSize(st.disk_total)} total</div>
              </div>
              <Ring percent={diskPct} color="#bf5af2" />
            </div>
          </div>

          <div className="mon-card mon-procs">
            <div className="mon-card-title">Processes (sorted by CPU)</div>
            <table className="proc-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th className="num">PID</th>
                  <th className="num">CPU</th>
                  <th className="num">Memory</th>
                </tr>
              </thead>
              <tbody>
                {st.procs.length === 0 && (
                  <tr><td colSpan={4} className="proc-empty">No process data from server</td></tr>
                )}
                {st.procs.map((p) => (
                  <tr key={p.pid}>
                    <td className="proc-name">{p.name}</td>
                    <td className="num">{p.pid}</td>
                    <td className={`num ${p.cpu >= 100 ? "hot" : p.cpu >= 30 ? "warm" : ""}`}>{p.cpu.toFixed(1)}%</td>
                    <td className="num">{p.mem.toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}