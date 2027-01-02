import Welcome from "./components/Welcome";
import { useChallenge } from "./challenge";
import ChallengeDialog from "./components/ChallengeDialog";
import { ConnectionProgress } from "./components/ConnectionProgress";
import { warmSweep } from "./components/liquid-glass/glass-sweep";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Commands, useMacMenu, useShortcuts } from "./components/Commands";
import { RetryConnection } from "./components/ConnectionError";
import TitleBar from "./components/TitleBar";
import { watchSession } from "./recovery";
import { watchDetached, receiveOutput } from "./floating";
import LibraryView from "./components/LibraryView";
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
import { MIN_SIDEBAR_WIDTH, useStore } from "./store";
import { monitorSessions } from "./monitoring";
import { watchNotifications } from "./notifications";
import { watchTunnelProfiles } from "./tunnelProfiles";
import { directTransfer, takeRoute } from "./transferRecovery";
import { loseBroadcastFocus } from "./broadcast";
import { uploadRefreshQueue } from "./uploadRefresh";
import * as api from "./api";
import { errorMessage } from "./errors";
import { isMac, sessionTitle, terminals } from "./util";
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
    destructive: true,
    allowSkip: true,
    skipLabel: "Keep existing",
  });
  if (choice === "cancel" || !useStore.getState().sessions.some((s) => s.id === sid && s.connected)) return;
  try {
    await directTransfer(p.kind, sid, local, remote, choice);
    // The retry gets a new task ID. Retire only the superseded failure.
    useStore.setState((st) => ({ transfers: st.transfers.filter((t) => t.taskId !== p.task_id) }));
  } catch (e) {
    useStore.getState().showToast(errorMessage(e));
  }
}

export default function App() {
  useShortcuts();
  const challenge = useChallenge(s=>s.current);
  useEffect(watchSession, []);
  // Prepare the wave shaders during idle time, without capturing a form.
  useEffect(() => warmSweep(), []);
  useEffect(watchNotifications, []);
  useEffect(watchTunnelProfiles, []);
  useEffect(watchDetached, []);

  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const { ask, prompt } = useConflictQueue();
  const { sessions, dialog, hostKey, split, setSplit, loadHosts, view, sidebarWidth, setSidebarWidth } = useStore();
  const { sidebar: configured, terminalFocus, activeId, connectionError, tool, connecting } = useStore();
  const active = sessions.find(s => s.id === activeId);
  const focused = terminalFocus && !!active && view === "terminal";
  const sidebar = configured && !focused;
  useEffect(() => {
    if (terminalFocus && !focused) useStore.setState({ terminalFocus: false });
  }, [focused, terminalFocus]);
  const dock = !focused && !active?.local && (active?.fileMode ?? "dock") === "dock";
  const filesVisible = view === "sftp" || (view === "terminal" && dock);
  const mainRef = useRef<HTMLDivElement>(null);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [setOpen, setSetOpen] = useState(false);
  useEffect(() => {
    loadHosts();
    const monitors = monitorSessions();
    const uploads = uploadRefreshQueue();
    const un: UnlistenFn[] = [];
    let disposed = false;
    const reg = (p: Promise<UnlistenFn>) => {
      p.then((f) => {
        if (disposed) f();
        else un.push(f);
      });
    };

    reg(getCurrentWindow().onFocusChanged(({ payload }) => {
      if (!payload) loseBroadcastFocus();
    }));
    reg(
      listen<TermDataPayload>("term:data", (e) => {
        receiveOutput(e.payload);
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
          route: takeRoute(p.task_id),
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
        if (p.kind === "upload" && p.done && !p.error && p.uploaded) {
          uploads.add(p.uploaded.session_id, p.uploaded.remote);
        }
        if (p.done && !p.error && p.skipped_total > 0) {
          const first = p.skipped.slice(0, 2).join("; ");
          st.showToast(
            `${p.name}: ${p.skipped_total} item${p.skipped_total === 1 ? "" : "s"} skipped${first ? ` (${first}${p.skipped_total > 2 ? "; …" : ""})` : ""}`
          );
        }
      })
    );

    reg(listen<MonitorStatsPayload>("monitor:stats", e => monitors.stats(e.payload)));
    reg(listen<MonitorErrorPayload>("monitor:error", e => monitors.error(e.payload)));

    return () => {
      disposed = true;
      monitors.dispose();
      uploads.dispose();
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

  useEffect(() => {
    const timer = window.setInterval(() => {
      const st = useStore.getState();
      if (!navigator.onLine || st.dialog || st.restoring || st.hostKey || st.connecting || st.connectionError) return;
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

  const library = view === "library";
  const hasDrawer = sessions.length > 0 || library;
  const blocked = !!(tool || connecting || dialog || hostKey || connectionError || prompt || cfgOpen || setOpen);
  useMacMenu(blocked || !!challenge, () => setSetOpen(true));
  const desktop = useRef<HTMLDivElement>(null);
  const previousFocus = useRef(focused);
  useLayoutEffect(() => {
    if (previousFocus.current === focused) return;
    previousFocus.current = focused;
    const root = desktop.current;
    if (!root || view !== "terminal") return;
    // Settle both axes before xterm's ResizeObserver runs. Animating the
    // grid dimensions rewraps scrollback on every frame of the transition.
    for (const el of root.querySelectorAll(".side-drawer, .tb-brand, .term-region, .divider")) {
      for (const animation of el.getAnimations()) {
        if (animation instanceof CSSTransition && ["width", "height"].includes(animation.transitionProperty)) {
          animation.finish();
        }
      }
    }
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      root.querySelector(".terminal-card")?.animate(
        [{ opacity: .92, transform: `translateY(${focused ? 3 : -3}px)` }, { opacity: 1, transform: "none" }],
        { duration: 150, easing: "ease-out" },
      );
    }
  }, [focused, view]);

  useEffect(() => {
    if (!library || blocked) return;
    const back = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
          document.querySelector('[aria-expanded="true"][role="combobox"], .tx-menu, [role="menu"]')) return;
      if (event.target instanceof HTMLInputElement && event.target.type === "search" && event.target.value) return;
      useStore.getState().setView("terminal");
    };
    window.addEventListener("keydown", back);
    return () => window.removeEventListener("keydown", back);
  }, [library, blocked]);
  const formOpen = setOpen || !!dialog;
  const opener = useRef<HTMLElement | null>(null);
  const restoreOpener = useRef(false);
  const formWasOpen = useRef(false);
  useEffect(() => {
    desktop.current?.toggleAttribute("inert", blocked);
    if (hostKey || (blocked && library && (dialog || tool?.kind === "group"))) restoreOpener.current = true;
    if (!blocked && restoreOpener.current) {
      restoreOpener.current = false;
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    }
    if (formWasOpen.current && !blocked && activeId && view === "terminal") {
      const search = desktop.current?.querySelector<HTMLInputElement>(".term-find input");
      if (search) search.focus();
      else terminals.get(activeId)?.term.focus();
    }
    formWasOpen.current = formOpen;
  }, [blocked, formOpen, activeId, view, library, dialog, tool, hostKey]);

  return (
    <div className={`app ${isMac() ? "mac" : "desktop"} ${sidebar && hasDrawer ? "has-side" : ""}`} style={{ "--sidebar-w": `${sidebarWidth}px` } as React.CSSProperties}>
      <div ref={desktop} className="window-content" data-view={sessions.length ? view : "welcome"} onClickCapture={event => {
        if (event.target instanceof Element) opener.current = event.target.closest("button");
      }}>
      <TitleBar footer={sidebar ? footer : null} onOpenConfig={() => setCfgOpen(true)} onOpenSettings={() => setSetOpen(true)} />
      <div className="body">
        {hasDrawer && (
          <>
            <div className="side-drawer" inert={!sidebar}>
              <Sidebar />
              <div className="sidebar-footer" ref={setFooter} />
            </div>
            <div
              className="side-resizer"
              title="Drag to resize the sidebar, double-click to reset"
              onMouseDown={startSideDrag}
              onDoubleClick={() => setSidebarWidth(MIN_SIDEBAR_WIDTH)}
            />
          </>
        )}
        <div className="main" ref={mainRef} id="session-panel"
          role={active && !library ? "tabpanel" : undefined}
          aria-label={active && !library ? (view === "sftp" ? "SFTP · " : "") + sessionTitle(sessions, active) : undefined}>
          {library && <LibraryView />}
          {sessions.length > 0 ? (
            <>
              <div className={`split-view ${view === "sftp" ? "full-files" : filesVisible ? "docked" : "shell-only"}`}
                style={{ display: library || view === "monitor" ? "none" : "flex" }}>
                <div className="term-region" inert={view !== "terminal"}
                  style={{ height: view === "sftp" ? 0 : filesVisible ? `${active?.fileSplit ?? split}%` : "100%" }}>
                  <TerminalArea />
                </div>
                <div className="divider" onMouseDown={startDrag} onDoubleClick={() => setSplit(52)}>
                  <div className="divider-grip" />
                </div>
                <div className="files-region" inert={!filesVisible}>
                  {sessions.filter(s => !s.local).map(s => <FilePanel key={s.id} session={s} ask={ask} />)}
                </div>
              </div>
              {view === "monitor" && <MonitorPanel />}
            </>
          ) : !library && (
            <Welcome />
          )}
          {!library && <StatusBar />}
        </div>
      </div>
      </div>
      {challenge && <ChallengeDialog key={challenge.id} request={challenge}/>}
      {connecting && !dialog && !challenge && <ConnectionProgress />}
      <Commands settings={() => setSetOpen(true)} config={() => setCfgOpen(true)} />
      {connectionError && !dialog && <RetryConnection />}
      {dialog && <ConnectDialog covered={!!challenge || !!hostKey}/>}
      <HostKeyDialog />
      {cfgOpen && <SshConfigEditor onClose={() => setCfgOpen(false)} />}
      {setOpen && <Settings onClose={() => setSetOpen(false)} />}
      {prompt && !dialog && !tool && !connectionError && !connecting && !cfgOpen && !setOpen && !hostKey &&
        <ConflictDialog prompt={prompt} />}

    </div>
  );
}
