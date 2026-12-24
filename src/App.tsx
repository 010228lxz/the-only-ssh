import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Commands, useShortcuts } from "./components/Commands";
import { RetryConnection } from "./components/ConnectionError";
import { LayoutGrid, Search } from "lucide-react";
import TitleBar from "./components/TitleBar";
import Sidebar from "./components/Sidebar";
import TerminalArea from "./components/TerminalArea";
import ConflictDialog, { useConflictQueue, type Ask } from "./components/ConflictDialog";
import FilePanel from "./components/FilePanel";
import MonitorPanel from "./components/MonitorPanel";
import StatusBar from "./components/StatusBar";
import ConnectDialog from "./components/ConnectDialog";
import HostKeyDialog from "./components/HostKeyDialog";
import SshConfigEditor from "./components/SshConfigEditor";
import Settings from "./components/Settings";
import { useShortcutLabel } from "./shortcuts";
import { useStore } from "./store";
import * as api from "./api";
import { errorMessage } from "./errors";
import { DEFAULT_GROUP, b64ToBytes, writeTerm, isMac, terminals } from "./util";
import logo from "./assets/logo.png";
import type {
  MonitorErrorPayload,
  MonitorStatsPayload,
  ProgressPayload,
  TermClosedPayload,
  TermDataPayload,
} from "./types";

async function retryConflict(p: ProgressPayload, ask: Ask) {
  if (!p.retry) return;
  const { session_id: sid, local, remote, conflict } = p.retry;
  const session = useStore.getState().sessions.find((s) => s.id === sid && s.connected);
  if (!session) return;
  const choice = await ask({
    title: "Destination already exists",
    message: `Retry the ${p.kind} of “${p.name}” for ${session.title}? For folders, your choice applies to all matching files. Cancel leaves completed files in place.`,
    names: [conflict],
    overwriteLabel: "Retry and overwrite",
    allowSkip: true,
    skipLabel: "Keep existing",
  });
  if (choice === "cancel" || !useStore.getState().sessions.some((s) => s.id === sid && s.connected)) return;
  try {
    if (p.kind === "upload") await api.sftpUpload(sid, local, remote, choice);
    else await api.sftpDownload(sid, remote, local, choice);
    // The retry gets a new task ID. Retire only the superseded failure.
    useStore.setState((st) => ({ transfers: st.transfers.filter((t) => t.taskId !== p.task_id) }));
  } catch (e) {
    useStore.getState().showToast(errorMessage(e));
  }
}

export default function App() {
  useShortcuts();
  const paletteLabel = useShortcutLabel("palette");
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const { ask, prompt } = useConflictQueue();
  const { sessions, dialog, hostKey, toast, split, setSplit, loadHosts, openDialog, view, sidebarWidth, setSidebarWidth, hosts, hostsError, connect } = useStore();
  const { sidebar, activeId, connectionError, tool, restoring, workspaces, restore, connecting, openTool } = useStore();
  const active = sessions.find(s => s.id === activeId);
  const dock = !active?.local && (active?.fileMode ?? "dock") === "dock";
  const filesVisible = view === "sftp" || (view === "terminal" && dock);
  const mainRef = useRef<HTMLDivElement>(null);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [setOpen, setSetOpen] = useState(false);
  const defaultHosts = hosts.filter((h) => h.group === DEFAULT_GROUP);
  const welcomeHosts = defaultHosts.length > 0 ? defaultHosts : hosts;

  useEffect(() => {
    loadHosts();
    const un: UnlistenFn[] = [];
    let disposed = false;
    const reg = (p: Promise<UnlistenFn>) => {
      p.then((f) => {
        if (disposed) f();
        else un.push(f);
      });
    };

    reg(
      listen<TermDataPayload>("term:data", (e) => {
        writeTerm(e.payload.session_id, b64ToBytes(e.payload.data));
      })
    );
    reg(
      listen<TermClosedPayload>("term:closed", (e) => {
        useStore.getState().markClosed(e.payload.session_id, e.payload.reason, e.payload.message);
      })
    );
    reg(
      listen<ProgressPayload>("transfer:progress", (e) => {
        const p = e.payload;
        const st = useStore.getState();
        st.upsertTransfer({
          taskId: p.task_id,
          name: p.name,
          kind: p.kind,
          transferred: p.transferred,
          total: p.total,
          done: p.done,
          error: p.error,
          errorKind: p.error_kind,
          skipped: p.skipped,
          skippedTotal: p.skipped_total,
        });
        if (p.done && p.error_kind === "already_exists") void retryConflict(p, ask);
        if (p.done && !p.error && p.skipped_total > 0) {
          const first = p.skipped.slice(0, 2).join("; ");
          st.showToast(
            `${p.name}: ${p.skipped_total} item${p.skipped_total === 1 ? "" : "s"} skipped${first ? ` (${first}${p.skipped_total > 2 ? "; …" : ""})` : ""}`
          );
        }
      })
    );

    reg(
      listen<MonitorStatsPayload>("monitor:stats", (e) => {
        useStore.getState().ingestStats(e.payload.session_id, e.payload.stats);
      })
    );
    reg(
      listen<MonitorErrorPayload>("monitor:error", (e) => {
        useStore.getState().setMonitorError(e.payload.session_id, e.payload.error);
      })
    );

    return () => {
      disposed = true;
      un.forEach((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasDraft = sessions.some(s => s.editing);
  useEffect(() => {
    if (!hasDraft) return;
    const unlisten = getCurrentWindow().onCloseRequested(e => {
      e.preventDefault();
      const state = useStore.getState();
      const session = state.sessions.find(s => s.editing);
      if (session) {
        state.setActive(session.id);
        state.setFilesMode(session.fileMode === "tab" ? "tab" : "dock");
        state.showToast("Save your edits or stop syncing before closing The Only SSH");
      }
    });
    return () => { void unlisten.then(fn => fn()); };
  }, [hasDraft]);

  const sessionsKey = sessions.map((s) => `${s.id}${s.connected ? "+" : "-"}`).join("|");
  const monitoredRef = useRef<Set<string>>(new Set());

  // Monitoring runs per host, continuously: it starts as soon as a connection is up and keeps
  // collecting in the background, switching tabs only changes what is shown; tabs of the same
  // host share one collection stream, and it stops when the session is disconnected or closed
  useEffect(() => {
    const desired = new Map<string, string>();
    for (const s of useStore.getState().sessions) {
      if (s.connected && !s.local && !desired.has(s.hostId)) desired.set(s.hostId, s.id);
    }
    const wanted = new Set(desired.values());
    const cur = monitoredRef.current;
    for (const sid of [...cur]) {
      if (!wanted.has(sid)) {
        cur.delete(sid);
        api.monitorStop(sid).catch(() => {});
        useStore.getState().setMonitorRunning(sid, false);
      }
    }
    for (const sid of wanted) {
      if (!cur.has(sid)) {
        cur.add(sid);
        useStore.getState().setMonitorRunning(sid, true);
        api.monitorStart(sid).catch((e) => useStore.getState().setMonitorError(sid, errorMessage(e)));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionsKey]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const st = useStore.getState();
      if (!navigator.onLine || st.dialog || st.restoring || st.hostKey || st.connecting.length || st.connectionError) return;
      const item = st.sessions.find(s => s.retry && !s.connected && !s.editing && !s.retry.running && s.retry.due <= Date.now());
      if (!item) return;
      if (!st.hosts.find(h => h.id === item.hostId)?.auto_reconnect) return st.patchSession(item.id, { retry: undefined });
      void st.connect(item.hostId, undefined, { automatic: true, reuse: false, replaceId: item.id });
    }, 500);
    return () => clearInterval(timer);
  }, []);

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = mainRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startY = e.clientY;
    const startSplit = active?.fileSplit ?? split;
    const height = el.querySelector(".split-view")?.clientHeight || rect.height;
    const move = (ev: MouseEvent) => {
      setSplit(startSplit + ((ev.clientY - startY) / height) * 100);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const startSideDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = useStore.getState().sidebarWidth;
    const move = (ev: MouseEvent) => setSidebarWidth(startW + ev.clientX - startX);
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing-h");
    };
    document.body.classList.add("resizing-h");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const blocked = !!(tool || connecting.length || dialog || hostKey || connectionError || prompt || cfgOpen || setOpen);
  const desktop = useRef<HTMLDivElement>(null);
  const settingsWasOpen = useRef(false);
  useEffect(() => {
    desktop.current?.toggleAttribute("inert", blocked);
    if (settingsWasOpen.current && !blocked && activeId && view === "terminal") {
      const search = desktop.current?.querySelector<HTMLInputElement>(".term-find input");
      if (search) search.focus();
      else terminals.get(activeId)?.term.focus();
    }
    settingsWasOpen.current = setOpen;
  }, [blocked, setOpen, activeId, view]);

  return (
    <div className={`app ${isMac() ? "mac" : "desktop"} ${sidebar && sessions.length ? "has-side" : ""}`} style={{ "--sidebar-w": `${sidebarWidth}px` } as React.CSSProperties}>
      <div ref={desktop} className="window-content">
      <TitleBar footer={sidebar ? footer : null} onOpenConfig={() => setCfgOpen(true)} onOpenSettings={() => setSetOpen(true)} />
      <div className="body">
        {sessions.length > 0 && (
          <>
            <div className="side-drawer" ref={node => node?.toggleAttribute("inert", !sidebar)}>
              <Sidebar />
              <div className="sidebar-footer" ref={setFooter} />
            </div>
            <div
              className="side-resizer"
              title="Drag to resize the sidebar, double-click to reset"
              onMouseDown={startSideDrag}
              onDoubleClick={() => setSidebarWidth(272)}
            />
          </>
        )}
        <div className="main" ref={mainRef}>
          {sessions.length > 0 ? (
            <>
              <div className={`split-view ${view === "sftp" ? "full-files" : filesVisible ? "docked" : "shell-only"}`}
                style={{ display: view === "monitor" ? "none" : "flex" }}>
                <div className="term-region" ref={node => node?.toggleAttribute("inert", view !== "terminal")}
                  style={{ height: view === "sftp" ? 0 : filesVisible ? `${active?.fileSplit ?? split}%` : "100%" }}>
                  <TerminalArea />
                </div>
                <div className="divider" onMouseDown={startDrag} onDoubleClick={() => setSplit(52)}>
                  <div className="divider-grip" />
                </div>
                <div className="files-region" ref={node => node?.toggleAttribute("inert", !filesVisible)}>
                  {sessions.filter(s => !s.local).map(s => <FilePanel key={s.id} session={s} ask={ask} />)}
                </div>
              </div>
              {view === "monitor" && <MonitorPanel />}
            </>
          ) : (
            <div className="welcome">
              <img className="welcome-logo-img" src={logo} alt="The Only SSH" />
              <div className="welcome-title">The Only SSH</div>
              <div className="welcome-sub">SSH terminal and remote files</div>
              <div className="welcome-group">
                <div className="welcome-group-title">{defaultHosts.length ? DEFAULT_GROUP : "Connections"}</div>
                {welcomeHosts.map((h) => (
                  <button key={h.id} className="welcome-host" onClick={() => connect(h.id)} title={`${h.username}@${h.host}:${h.port}`}>
                    <span className="dot" />
                    <span className="welcome-host-name">{h.name}</span>
                    <span className="welcome-host-addr">{h.username}@{h.host}</span>
                    <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M6 3l5 5-5 5" /></svg>
                  </button>
                ))}
                {welcomeHosts.length === 0 && !hostsError && (
                  <div className="welcome-empty">No hosts yet. Use the button below to create a connection</div>
                )}
                {hostsError && <div className="welcome-error">{hostsError}</div>}
              </div>
              {workspaces.length > 0 && <div className="welcome-group">
                <div className="welcome-group-title">Workspaces</div>
                {workspaces.map(w => <button key={w.id} className="welcome-host" onClick={() => restore(w)}>
                  <LayoutGrid size={15} /><span className="welcome-host-name">{w.name}</span>
                </button>)}
              </div>}
              <div className="start-actions"><button className="btn-ghost" onClick={() => connect("@local", undefined, { reuse: false })}>Local Terminal</button>
              <button className="btn-primary" onClick={() => openDialog({ mode: "new", host: null })}>
                New Connection
              </button></div>
              <button className="welcome-tip" onClick={() => openTool({ kind: "palette" })}>
                <Search size={14} /> Search hosts and commands {paletteLabel && <kbd>{paletteLabel}</kbd>}
              </button>
            </div>
          )}
          <StatusBar />
        </div>
      </div>
      </div>
      {connecting.length > 0 && !dialog && <div className="modal-mask connecting">
        <div className="modal" role="status">{restoring
          ? `Opening ${restoring.workspace.name} · ${restoring.opened.length + 1} of ${restoring.workspace.panes.length}`
          : "Connecting…"}
          <button className="btn-ghost" onClick={useStore.getState().stopWaiting}>Stop Waiting</button>
        </div>
      </div>}
      <Commands settings={() => setSetOpen(true)} config={() => setCfgOpen(true)} />
      {connectionError && !dialog && <RetryConnection />}
      {dialog && <ConnectDialog />}
      <HostKeyDialog />
      {cfgOpen && <SshConfigEditor onClose={() => setCfgOpen(false)} />}
      {setOpen && <Settings onClose={() => setSetOpen(false)} />}
      {prompt && !dialog && !tool && !connectionError && !connecting.length && !cfgOpen && !setOpen && !hostKey &&
        <ConflictDialog prompt={prompt} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
