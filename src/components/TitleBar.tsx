import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import logo from "../assets/logo.png";
import { useShortcutLabel } from "../shortcuts";
import { useStore } from "../store";
import * as api from "../api";
import { fmtSize, sessionTitle } from "../util";
import { leaves } from "../layout";
import { startPaneDrag } from "../paneDrag";
import { dockTab, floatTab, focusWindow, useDetached } from "../floating";
import Popover, { below, type Anchor, usePresence } from "./Popover";
import {
  Activity,
  AppWindow,
  PanelsTopLeft,
  Folder,
  PanelBottom,
  Maximize2,
  EyeOff,
  ChevronDown,
  ArrowDownUp,
  Columns2,
  FileCode,
  PanelLeft,
  Plus,
  Search,
  Settings,
  X,
} from "lucide-react";
import { isMac } from "../util";

const win = getCurrentWindow();
const TX_W = 320;

export default function TitleBar({
  footer,
  onOpenConfig,
  onOpenSettings,
}: {
  footer: HTMLDivElement | null;
  onOpenConfig: () => void;
  onOpenSettings: () => void;
}) {
  const { sessions, activeId, setActive, closeSession, openDialog, hosts, connect, transfers, clearTransfers } =
    useStore();
  const { tabs, toggleSidebar, openTool, setFilesMode, view, sideMode, sidebar } = useStore();
  const palette = useShortcutLabel("palette");
  const detached = useDetached();
  const monitoring = sidebar && sideMode === "monitor";
  const docked = activeId && view === "terminal" && sessions.find(s => s.id === activeId)?.fileMode === "dock";
  const [filesMenu, setFilesMenu] = useState<Anchor | null>(null);
  const lastFocused = useRef<string[]>([]);
  const tabRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (activeId) {
      lastFocused.current = [
        activeId,
        ...lastFocused.current.filter((id) => id !== activeId && sessions.some((s) => s.id === id)),
      ];
    }
    tabRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, view, tabs]);
  const [addOpen, setAddOpen] = useState(false);
  const [addPos, setAddPos] = useState({ top: 0, left: 0 });
  const [txOpen, setTxOpen] = useState(false);
  const [txPos, setTxPos] = useState<React.CSSProperties>({});
  const addRef = useRef<HTMLDivElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const txBtnRef = useRef<HTMLDivElement>(null);
  const txPanelRef = useRef<HTMLDivElement>(null);
  const active = sessions.find((s) => s.id === activeId) ?? null;
  const txActive = transfers.filter((t) => !t.done).length;
  const showAdd = usePresence(addOpen);
  const showTx = usePresence(txOpen);
  const txDone = transfers.some((t) => t.done);

  const toggleAdd = () => {
    if (addOpen) {
      setAddOpen(false);
      return;
    }
    const r = addRef.current?.getBoundingClientRect();
    if (r) {
      setAddPos({
        top: r.bottom + 5,
        left: Math.max(8, Math.min(r.left, window.innerWidth - 280)),
      });
    }
    setTxOpen(false);
    setAddOpen(true);
  };

  const toggleTx = () => {
    if (txOpen) {
      setTxOpen(false);
      return;
    }
    const r = txBtnRef.current?.getBoundingClientRect();
    if (r) {
      setTxPos(footer ? { bottom: innerHeight - r.top + 6, left: r.left } :
        { top: r.bottom + 5, left: Math.max(8, r.right - TX_W) });
    }
    setAddOpen(false);
    setTxOpen(true);
  };

  useEffect(() => {
    if (!addOpen && !txOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (
        addRef.current?.contains(t) ||
        addMenuRef.current?.contains(t) ||
        txBtnRef.current?.contains(t) ||
        txPanelRef.current?.contains(t)
      )
        return;
      setAddOpen(false);
      setTxOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAddOpen(false);
        setTxOpen(false);
      }
    };
    const onResize = () => {
      setAddOpen(false);
      setTxOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [addOpen, txOpen]);

  const actions = <>
      <div className="tb-switch" ref={txBtnRef}>
        <button className="tb-switch-btn tb-tx-btn" title="Transfers" onClick={toggleTx}>
          <ArrowDownUp size={20} />{footer && "Transfers"}
          {txActive > 0 && <span className="tb-badge">{txActive}</span>}
        </button>
      </div>

      <div className="app-preferences">
        {footer && <><img src={logo} alt="" /><strong>The Only SSH</strong></>}
        <button className="tb-switch-btn" title="Settings" onClick={onOpenSettings}>
          <Settings size={19} />
        </button>
      </div>
    </>;

  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="tb-brand" data-tauri-drag-region>
        {active && (
          <button className="tb-switch-btn" title="Toggle sidebar" onClick={toggleSidebar}>
            <PanelLeft size={21} />
          </button>
        )}

      </div>

      <div className="tb-tabs" ref={tabRef}>
        {tabs.map((t) => {
          const ids = leaves(t);
          const selected = view !== "sftp" && !!activeId && ids.includes(activeId);
          const focused = selected ? activeId : (lastFocused.current.find((id) => ids.includes(id)) ?? ids[0]);
          const s = sessions.find((x) => x.id === focused)!;
          return (
            <div
              key={ids[0]}
              data-terminal-tab={s.id}
              onPointerDown={e => !detached[s.id] && startPaneDrag(e, s.id, true)}
              className={`tb-tab ${selected ? "active" : ""} ${detached[s.id] ? "away" : ""}`}
              title={sessionTitle(sessions, s)}
              onClick={() => detached[s.id] ? focusWindow(s.id) : setActive(s.id)}
            >
              {detached[s.id] ? <AppWindow size={16} /> : <span className={`dot ${s.connected ? "on" : ""}`} />}
              <span className="tb-tab-name">
                {sessionTitle(sessions, s)}
                {ids.some((id) => sessions.find((x) => x.id === id)?.editing) ? " •" : ""}
              </span>
              {ids.length > 1 && <small title="Panes">{ids.length}</small>}
              <button
                className="tb-tab-close"
                title={detached[s.id] ? "Bring tab back" : ids.length > 1 ? "Close focused pane" : "Close terminal"}
                onClick={(e) => {
                  e.stopPropagation();
                  if (detached[s.id]) dockTab(s.id);
                  else closeSession(s.id);
                }}
              >
                {detached[s.id] ? <PanelsTopLeft size={16}/> : <X size={16} />}
              </button>
            </div>
          );
        })}
        {sessions
          .filter((s) => s.fileMode === "tab")
          .map((s) => (
            <div
              key={"files-" + s.id}
              className={`tb-tab ${view === "sftp" && s.id === activeId ? "active" : ""}`}
              title={"SFTP · " + sessionTitle(sessions, s)}
              onClick={() => setActive(s.id, "sftp")}
            >
              <Folder size={15} />
              <span className="tb-tab-name">SFTP · {sessionTitle(sessions, s)}</span>
              <button
                className="tb-tab-close"
                title="Close SFTP tab"
                onClick={(e) => {
                  e.stopPropagation();
                  setFilesMode("hidden", s.id);
                }}
              >
                <X size={16} />
              </button>
            </div>
          ))}
      </div>

        <div className="tb-tab-add-wrap" ref={addRef}>
          <button aria-expanded={addOpen} className="tb-tab-add" title="New terminal" onClick={toggleAdd}>
            <Plus size={21} />
          </button>
        </div>

      {showAdd &&
        createPortal(
          <div
            className="tb-menu"
            aria-hidden={!addOpen}
            ref={addMenuRef}
            style={{ top: addPos.top, left: addPos.left, width: 260 }}
          >
            {active && !active.local && (
              <div
                className="tb-menu-item tb-menu-add"
                onClick={() => {
                  connect(active.hostId, undefined, { reuse: false });
                  setAddOpen(false);
                }}
              >
                <span className="plus">+</span> New terminal on this host ({active.title})
              </div>
            )}
            <button className="tb-menu-item tb-menu-add" onClick={() => {
              setAddOpen(false);
              void connect("@local", undefined, { reuse: false });
            }}><span className="plus">+</span> Local Terminal</button>
            {hosts.length > 0 && <div className="tb-menu-sep" />}
            {hosts.map((h) => (
              <div
                key={h.id}
                className="tb-menu-item"
                title={`${h.username}@${h.host}:${h.port}`}
                onClick={() => {
                  connect(h.id);
                  setAddOpen(false);
                }}
              >
                <span className={`dot ${sessions.some((s) => s.hostId === h.id && s.connected) ? "on" : ""}`} />
                <span className="tb-menu-name">{h.name}</span>
                <span className="tb-menu-addr">{h.host}</span>
              </div>
            ))}
            <div className="tb-menu-sep" />
            <div
              className="tb-menu-item tb-menu-add"
              onClick={() => {
                openDialog({ mode: "new", host: null });
                setAddOpen(false);
              }}
            >
              <span className="plus">+</span> New connection…
            </div>
            <button
              className="tb-menu-item config-shortcut"
              title="Edit local SSH config"
              onClick={() => {
                setAddOpen(false);
                onOpenConfig();
              }}
            >
              <FileCode size={15} />
              Edit SSH Config
            </button>
          </div>,
          document.body,
        )}

      <div className="tb-fill" data-tauri-drag-region />

      {active && !active.local && (
        <>
          <div className="file-switch" data-open={!!docked || view === "sftp"}>
            <button title="Toggle SFTP" aria-pressed={!!docked || view === "sftp"}
              onClick={() => setFilesMode(docked || view === "sftp" ? "hidden" : active.fileMode === "tab" ? "tab" : "dock")}>
              <Folder size={19} /><span>SFTP</span>
            </button>
            <button title="SFTP view" aria-expanded={!!filesMenu} onClick={e => setFilesMenu(below(e.currentTarget))}>
              <ChevronDown size={15} />
            </button>
          </div>
          {view !== "sftp" && <button className="tb-switch-btn monitor-switch" aria-pressed={monitoring}
            title="Monitor" onClick={() => useStore.setState({ sidebar: true, sideMode: monitoring ? "recent" : "monitor", view: "terminal" })}>
            <Activity size={19} /><span>Monitor</span>
          </button>}
          <Popover at={filesMenu} close={() => setFilesMenu(null)}>
            <button onClick={() => setFilesMode("dock")}>
              <PanelBottom />
              Dock Below Terminal
            </button>
            <button onClick={() => setFilesMode("tab")}>
              <Maximize2 />
              Open in SFTP Tab
            </button>
            <button onClick={() => setFilesMode("hidden")}>
              <EyeOff />
              Hide SFTP
            </button>
          </Popover>
        </>
      )}
      {active && view === "terminal" && <button className="tb-switch-btn" data-float
        title={detached[active.id] ? "Return tab to main window" : "Move tab to new window"}
        onClick={() => detached[active.id] ? dockTab(active.id) : void floatTab(active.id)}>
        {detached[active.id] ? <PanelsTopLeft size={19} /> : <AppWindow size={19} />}
      </button>}
      {active && !detached[active.id] && (
        <button
          className="tb-switch-btn"
          title="Split terminal"
          onClick={() => openTool({ kind: "palette", query: "Split " })}
        >
          <Columns2 size={18} />
        </button>
      )}
      {!footer && <button
        className="tb-switch-btn"
        title={palette ? `Command palette (${palette})` : "Command palette"}
        onClick={() => openTool({ kind: "palette" })}
      >
        <Search size={19} />
      </button>}
      {footer ? createPortal(actions, footer) : actions}
      {showTx &&
        createPortal(
          <div
            className="tx-menu"
            aria-hidden={!txOpen}
            ref={txPanelRef}
            style={{ ...txPos, width: TX_W }}
          >
            <div className="tx-head">
              <span>Transfers</span>
              {txDone && (
                <button className="btn-mini" onClick={clearTransfers}>
                  Clear completed
                </button>
              )}
            </div>
            <div className="tx-list">
              {transfers.length === 0 && <div className="tx-empty">No transfers yet</div>}
              {[...transfers].reverse().map((t) => {
                const pct = t.total ? Math.min(100, (t.transferred / t.total) * 100) : 0;
                return (
                  <div className="tx-item" key={t.taskId}>
                    <span className={`tx-kind ${t.kind}`}>{t.kind === "upload" ? "↑" : "↓"}</span>
                    <div className="tx-body">
                      <div className="tx-name" title={t.name}>
                        {t.name}
                      </div>
                      {!t.done && (
                        <div className="tx-bar">
                          <div className="tx-bar-fill" style={{ width: t.total ? `${pct}%` : "30%" }} />
                        </div>
                      )}
                      <div className="tx-meta">
                        <span>
                          {fmtSize(t.transferred)}
                          {t.total ? ` / ${fmtSize(t.total)}` : ""}
                        </span>
                        {t.done ? (
                          t.error ? (
                            t.errorKind === "cancelled" ? (
                              <span className="tx-cancelled">Cancelled</span>
                            ) : (
                              <span className="tx-err" title={t.error}>
                                Failed
                              </span>
                            )
                          ) : (
                            <span className="tx-ok">
                              Completed
                              {!!t.skippedTotal && (
                                <span className="tx-skip" title={(t.skipped ?? []).join("\n")}>
                                  {" "}
                                  · {t.skippedTotal} skipped
                                </span>
                              )}
                            </span>
                          )
                        ) : (
                          <span className="tx-pct">
                            {t.speed > 0 && <span className="tx-speed">{fmtSize(t.speed)}/s · </span>}
                            {t.total ? `${pct.toFixed(0)}%` : "In progress"}
                          </span>
                        )}
                      </div>
                      {t.done && t.error && t.errorKind !== "cancelled" && (
                        <div className="tx-errmsg">{t.error}</div>
                      )}
                    </div>
                    {!t.done && (
                      <button
                        className="icon-btn tx-cancel"
                        title="Cancel transfer"
                        onClick={() => api.transferCancel(t.taskId).catch(() => {})}
                      >
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                        >
                          <path d="M3 3l10 10M13 3L3 13" />
                        </svg>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>,
          document.body,
        )}

      {!isMac() && (
        <div className="tb-controls">
          <button className="tb-btn" title="Minimize" onClick={() => win.minimize()}>
            <svg width="10" height="10" viewBox="0 0 10 10">
              <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </button>
          <button className="tb-btn" title="Maximize" onClick={() => win.toggleMaximize()}>
            <svg width="10" height="10" viewBox="0 0 10 10">
              <rect
                x="1.5"
                y="1.5"
                width="7"
                height="7"
                rx="1.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
              />
            </svg>
          </button>
          <button className="tb-btn tb-close" title="Close" onClick={() => win.close()}>
            <svg width="10" height="10" viewBox="0 0 10 10">
              <path d="M1.5 1.5 L8.5 8.5 M8.5 1.5 L1.5 8.5" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
