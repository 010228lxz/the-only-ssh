import { useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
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
import { useStore } from "./store";
import * as api from "./api";
import { errorMessage } from "./errors";
import { DEFAULT_GROUP, b64ToBytes, writeTerm } from "./util";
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
  const { ask, prompt } = useConflictQueue();
  const { sessions, dialog, hostKey, toast, split, setSplit, loadHosts, openDialog, view, sidebarWidth, setSidebarWidth, hosts, hostsError, connect } = useStore();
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

  const sessionsKey = sessions.map((s) => `${s.id}${s.connected ? "+" : "-"}`).join("|");
  const monitoredRef = useRef<Set<string>>(new Set());

  // Monitoring runs per host, continuously: it starts as soon as a connection is up and keeps
  // collecting in the background, switching tabs only changes what is shown; tabs of the same
  // host share one collection stream, and it stops when the session is disconnected or closed
  useEffect(() => {
    const desired = new Map<string, string>();
    for (const s of useStore.getState().sessions) {
      if (s.connected && !desired.has(s.hostId)) desired.set(s.hostId, s.id);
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

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = mainRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startY = e.clientY;
    const startSplit = useStore.getState().split;
    const move = (ev: MouseEvent) => {
      setSplit(startSplit + ((ev.clientY - startY) / rect.height) * 100);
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

  return (
    <div className="app" style={{ "--sidebar-w": `${sidebarWidth}px` } as React.CSSProperties}>
      <TitleBar onOpenConfig={() => setCfgOpen(true)} onOpenSettings={() => setSetOpen(true)} />
      <div className="body">
        {sessions.length > 0 && (
          <>
            <Sidebar />
            <div
              className="side-resizer"
              title="Drag to resize the sidebar, double-click to reset"
              onMouseDown={startSideDrag}
              onDoubleClick={() => setSidebarWidth(256)}
            />
          </>
        )}
        <div className="main" ref={mainRef}>
          {sessions.length > 0 ? (
            <>
              <div
                className="split-view"
                style={{ display: view === "terminal" ? "flex" : "none" }}
              >
                <div className="term-region" style={{ height: `${split}%` }}>
                  <TerminalArea />
                </div>
                <div className="divider" onMouseDown={startDrag}>
                  <div className="divider-grip" />
                </div>
                <div className="files-region">
                  <FilePanel ask={ask} />
                </div>
              </div>
              {view === "monitor" && <MonitorPanel />}
            </>
          ) : (
            <div className="welcome">
              <img className="welcome-logo-img" src={logo} alt="LinuxSSH" />
              <div className="welcome-title">LinuxSSH</div>
              <div className="welcome-sub">Clean, elegant SSH terminal and remote file management</div>
              <div className="welcome-group">
                <div className="welcome-group-title">{DEFAULT_GROUP}</div>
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
              <button className="btn-primary" onClick={() => openDialog({ mode: "new", host: null })}>
                New connection
              </button>
              <div className="welcome-tip">Password or private key authentication · passwords are kept in your system credential store</div>
            </div>
          )}
        </div>
      </div>
      <StatusBar />
      {dialog && <ConnectDialog />}
      <HostKeyDialog />
      {cfgOpen && <SshConfigEditor onClose={() => setCfgOpen(false)} />}
      {setOpen && <Settings onClose={() => setSetOpen(false)} />}
      {prompt && !dialog && !cfgOpen && !setOpen && !hostKey &&
        <ConflictDialog prompt={prompt} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}