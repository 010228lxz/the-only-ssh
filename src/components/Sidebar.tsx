import { connectionFrom } from "./connectionSweep";
import { openSearch } from "./openSearch";
import { AppButton } from "./AppButton";
import { useEffect, useState } from "react";
import { useStore } from "../store";
import { fmtSize, fmtSizeShort } from "../util";
import { useShortcutLabel } from "../shortcuts";
import { EditConnectionButton, Library, SidebarMenu } from "./Library";
import FileTree from "./FileTree";
import PanelScroll from "./PanelScroll";
import { Folder, Star, Info, Activity, Search, Globe, Server, Plus } from "lucide-react";
import { useFileLibrary } from "../fileTools";
import { Sparkline } from "./MonitorPanel";

function BarRow({
  label,
  pct,
  sub,
  tone,
  detail,
}: {
  label: string;
  pct: number;
  sub: string;
  tone: "mem" | "swap" | "disk";
  detail?: boolean;
}) {
  return (
    <div className="sp-bar-group" title={`${sub} · ${pct.toFixed(1)}%`}>
      <div className="sp-bar-row">
        <span className="sp-label">{label}</span>
        <div className="side-bar">
          <div className={`side-bar-fill ${tone}`} style={{ width: `${Math.min(100, pct)}%` }} />
        </div>
        <span className={`side-mon-pct ${tone}`}>{pct.toFixed(0)}%</span>
      </div>
      {detail && <div className="sp-bar-sub">{sub.replace(/(\.\d*?)0+(?= )/g, "$1").replace(/\. /g, " ")}</div>}
    </div>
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

function SideMonitorPanel() {
  const { sessions, activeId, hosts, monitor, monCollapsed, toggleMonCollapsed, setView } = useStore();
  const [tab, setTab] = useState<"mon" | "sys">("mon");
  const active = sessions.find((s) => s.id === activeId);
  const host = hosts.find((h) => h.id === active?.hostId);
  const m = active ? monitor[active.hostId] : undefined;
  if (!active?.connected) return null;
  if (active.local) return <div className="local-note">Local Terminal<br /><small>Running on this computer</small></div>;
  const st = m?.stats;
  const memPct = st && st.mem_total ? (st.mem_used / st.mem_total) * 100 : 0;
  const swapPct = st && st.swap_total ? (st.swap_used / st.swap_total) * 100 : 0;
  const diskPct = st && st.disk_total ? (st.disk_used / st.disk_total) * 100 : 0;

  return (
    <div className="side-panel">
      <div className="side-panel-head">
        <div
          className="sp-conn-ip"
          title={`Current connection address${host ? ` · ${host.username}@${host.host}:${host.port}` : ""}`}
        >
          <span className="sp-ip-dot" />
          <span className="sp-ip-addr">{host?.host || st?.ip || "—"}</span>
          {host && host.port !== 22 && <span className="sp-ip-port">:{host.port}</span>}
        </div>
        <AppButton
          className="icon-btn sp-fold"
          title={tab === "mon" ? "System Info" : "Monitor"}
          onClick={() => {
            setTab(tab === "mon" ? "sys" : "mon");
            if (monCollapsed) toggleMonCollapsed();
          }}
        >
          {tab === "mon" ? <Info size={15} /> : <Activity size={15} />}
        </AppButton>
        <div className="sp-head-icons">
          <AppButton className="icon-btn sp-fold" title="Open full monitor view" onClick={() => setView("monitor")}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M9.5 2.5h4v4M13 3l-4.5 4.5M6.5 13.5h-4v-4M3 13l4.5-4.5" />
            </svg>
          </AppButton>
          <AppButton
            className="icon-btn sp-fold"
            title={monCollapsed ? "Expand" : "Collapse"}
            onClick={toggleMonCollapsed}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
              {monCollapsed ? <path d="M3 10l5-5 5 5" /> : <path d="M3 6l5 5 5-5" />}
            </svg>
          </AppButton>
        </div>
      </div>

      <div className="collapsible" aria-hidden={monCollapsed}>
        <div>
          <div className="side-panel-body">
            {!st && <div className="side-panel-empty">{m?.error ?? "Collecting…"}</div>}

            {st && tab === "mon" && (
              <>
                <AppButton quiet className="sp-cpu-ring" title="Inspect processes" onClick={() => {
                  setView("monitor");
                  requestAnimationFrame(() => document.querySelector(".proc-table")?.scrollIntoView({block:"nearest"}));
                }}>
                  <div className="sp-cpu-trend">
                    <span className="sp-label">
                      CPU<span>{st.cpu.toFixed(0)}%</span>
                    </span>
                    <Sparkline data={m!.cpuHist} max={100} color="var(--green)" id="sp-cpu" />
                  </div>
                </AppButton>
                <BarRow
                  label="Memory"
                  pct={memPct}
                  sub={`${fmtSize(st.mem_used)} / ${fmtSize(st.mem_total)}`}
                  tone="mem"
                  detail
                />
                {st.swap_total > 0 && (
                  <BarRow
                    label="Swap"
                    pct={swapPct}
                    sub={`${fmtSize(st.swap_used)} / ${fmtSize(st.swap_total)}`}
                    tone="swap"
                    detail
                  />
                )}
                <BarRow
                  label="Disk"
                  pct={diskPct}
                  sub={`${fmtSize(st.disk_used)} / ${fmtSize(st.disk_total)}`}
                  tone="disk"
                  detail
                />
                <div className="sp-net">
                  <div className="sp-net-vals">
                    <b>Network</b>
                    <span className="net-tx">↑ {fmtSize(st.tx_rate)}/s</span>
                    <span className="net-rx">↓ {fmtSize(st.rx_rate)}/s</span>
                  </div>
                  <div className="spark-stack">
                    <Sparkline data={m!.txHist} color="#44cc98" id="sp-tx" />
                    <Sparkline data={m!.rxHist} color="#0a84ff" id="sp-rx" />
                  </div>
                </div>
                <div className="sp-load">
                  Load {st.load1.toFixed(2)} / {st.load5.toFixed(2)} / {st.load15.toFixed(2)}
                </div>

                <div className="sp-procs">
                  <div className="sp-proc-head">
                    <span>Top Processes</span>
                    <span>CPU</span>
                    <span>Memory</span>
                  </div>
                  {st.procs.length === 0 && <div className="side-panel-empty">No process data from server</div>}
                  {st.procs.slice(0, 5).map((p) => (
                    <div
                      className="sp-proc-row"
                      key={p.pid}
                      title={`PID ${p.pid} · CPU ${p.cpu.toFixed(1)}% · Memory ${p.mem.toFixed(1)}%`}
                    >
                      <span className="sp-proc-name">{p.name}</span>
                      <span className={`sp-proc-num ${p.cpu >= 100 ? "hot" : p.cpu >= 30 ? "warm" : ""}`}>
                        {p.cpu.toFixed(1)}%
                      </span>
                      <span className="sp-proc-num">{p.mem.toFixed(1)}%</span>
                    </div>
                  ))}
                </div>

                <div
                  className="sp-dirs"
                  title="Top-level directories under /: each folder's own size and the free space on its filesystem (scanned every 30 seconds)"
                >
                  <div className="sp-proc-head sp-dir-head">
                    <span>Directory Usage</span>
                    <span>Used / free</span>
                  </div>
                  {st.dirs.length === 0 && <div className="side-panel-empty">Scanning directories…</div>}
                  {st.dirs.map((d) => {
                    const pct = d.total ? (d.used / d.total) * 100 : 0;
                    return (
                      <AppButton quiet
                        className="sp-dir-row"
                        onClick={() => {
                          const state = useStore.getState();
                          state.setFilesMode(active.fileMode === "tab" ? "tab" : "dock");
                          void state.listFiles(active.id,d.name);
                        }}
                        key={d.name}
                        title={`${d.name} contents use ${fmtSize(d.used)} (du, does not cross mount points) · its filesystem has ${fmtSize(d.avail)} free of ${fmtSize(d.total)} (df)`}
                      >
                        <div className="sp-dir-top">
                          <span className="sp-dir-name">{d.name}</span>
                          <span className="sp-dir-nums">
                            <span className="sp-dir-used">{fmtSizeShort(d.used)}</span>
                            <span className="sp-dir-avail">{fmtSizeShort(d.avail)} free</span>
                          </span>
                        </div>
                        <div className="side-bar">
                          <div className="side-bar-fill dir" style={{ width: `${Math.min(100, pct)}%` }} />
                        </div>
                      </AppButton>
                    );
                  })}
                </div>
              </>
            )}

            {st && tab === "sys" && (
              <div className="sp-sys">
                <div className="sp-sys-row">
                  <span>OS</span>
                  <b title={st.os}>{st.os || "—"}</b>
                </div>
                <div className="sp-sys-row">
                  <span>Kernel</span>
                  <b title={st.kernel}>{st.kernel || "—"}</b>
                </div>
                <div className="sp-sys-row">
                  <span>Hostname</span>
                  <b title={st.hostname}>{st.hostname || "—"}</b>
                </div>
                <div className="sp-sys-row">
                  <span>IP</span>
                  <b>{st.ip || "—"}</b>
                </div>
                <div className="sp-sys-row">
                  <span>Uptime</span>
                  <b>{fmtUptime(st.uptime)}</b>
                </div>
                <div className="sp-sys-row">
                  <span>Load</span>
                  <b>
                    {st.load1.toFixed(2)} / {st.load5.toFixed(2)} / {st.load15.toFixed(2)}
                  </b>
                </div>
                <div className="sp-sys-row">
                  <span>Memory</span>
                  <b>
                    {fmtSize(st.mem_used)} / {fmtSize(st.mem_total)}
                  </b>
                </div>
                <div className="sp-sys-row">
                  <span>Swap</span>
                  <b>{st.swap_total ? `${fmtSize(st.swap_used)} / ${fmtSize(st.swap_total)}` : "Not enabled"}</b>
                </div>
                <div className="sp-sys-row">
                  <span>Disk</span>
                  <b>
                    {fmtSize(st.disk_used)} / {fmtSize(st.disk_total)}
                  </b>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const recentKey = "linuxssh.recentHosts";
function readRecent(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(recentKey) || "[]");
    return Array.isArray(saved) ? saved.filter(id => typeof id === "string").slice(0, 6) : [];
  } catch { return []; }
}

function SidebarSearch() {
  const palette = useShortcutLabel("palette");
  return <AppButton className="sidebar-search" title="Search hosts and commands"
    onClick={event => openSearch(event.currentTarget)}>
    <Search size={19} />Search{palette && <kbd>{palette}</kbd>}
  </AppButton>;
}

export default function Sidebar() {
  const { sessions, activeId, sideMode, view, files, listFiles, sidebarWidth, hosts, connect, openDialog } = useStore();
  const favorites = useFileLibrary((s) => s.favorites);
  const active = sessions.find((s) => s.id === activeId);
  const [recent, setRecent] = useState(readRecent);
  const currentHost = active?.connected && !active.local ? active.hostId : null;
  useEffect(() => {
    if (!currentHost || recent[0] === currentHost) return;
    const next = [currentHost, ...recent.filter(id => id !== currentHost)].slice(0, 6);
    setRecent(next);
    localStorage.setItem(recentKey, JSON.stringify(next));
  }, [currentHost, recent]);
  const recentHosts = recent.flatMap(id => hosts.filter(h => h.id === id));
  if (active && view === "sftp") {
    const go = (path: string) => listFiles(active.id, path);
    return (
      <aside className="sidebar folder-side">
        <SidebarSearch />
        <PanelScroll className="side-content" key={active.id}>
          <div className="sidebar-brand">
            <Folder size={21} />
            {active.title}
          </div>
          <div className="side-heading">Bookmarks</div>
          <nav className="side-nav">
            <AppButton quiet onClick={() => go(".")}>
              <Folder size={16} />
              Home
            </AppButton>
            {(favorites[active.hostId] ?? []).map((path) => (
              <AppButton quiet key={path} title={path} data-folder={path} onClick={() => go(path)}>
                <Star size={15} />
                <span>{path}</span>
              </AppButton>
            ))}
          </nav>
          <div className="side-heading">Folders</div>
          <FileTree
            sid={active.id}
            currentPath={files[active.id]?.path ?? "/"}
            width={sidebarWidth - 24}
            hidden={active.showHidden}
            onNavigate={go}
          />
        </PanelScroll>
      </aside>
    );
  }
  return (
    <aside className="sidebar">
      <SidebarSearch />
      <SidebarMenu />
      <PanelScroll className="side-content" key={sideMode}>
        {sideMode === "monitor" ? <SideMonitorPanel /> : sideMode === "recent" ? (
          <section className="recent-hosts">
            <div className="side-heading">{recentHosts.length ? "Recent hosts" : "Saved hosts"}
              <button type="button" className="icon-btn" title="Add host" onClick={() => openDialog({mode:"new", host:null})}><Plus size={18} /></button>
            </div>
            {(recentHosts.length ? recentHosts : hosts).map(h => (
              <div className="host-entry" key={h.id} data-current={active?.hostId === h.id}>
                <button type="button" className="recent-host" aria-current={active?.hostId === h.id}
                  title={h.username + "@" + h.host + ":" + h.port} onClick={event => connect(h.id, undefined, connectionFrom(event.currentTarget))}>
                  {active?.hostId === h.id ? <Globe size={20} /> : <Server size={20} />}
                  <span>{h.name}<small>{h.username}@{h.host}</small></span>
                </button>
                <EditConnectionButton plain name={h.name} onClick={() => openDialog({ mode: "edit", host: h })} />
              </div>
            ))}
          </section>
        ) : <Library />}
        {sideMode === "monitor" && active && !active.connected && (
          <div className="side-disconnected">
            Disconnected
            <br />
            Reconnect to resume monitoring
          </div>
        )}
      </PanelScroll>
    </aside>
  );
}
