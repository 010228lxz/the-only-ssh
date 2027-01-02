import { GlassPopover, GlassPopoverContent, GlassPopoverTitle, GlassPopoverTrigger } from "./liquid-glass/glass-popover";
import { TransferDetails } from "./TransferDetails";
import { openSearch } from "./openSearch";
import { revealConnection } from "./connectionSweep";
import { AppButton } from "./AppButton";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import logo from "../assets/logo.png";
import { useShortcutLabel } from "../shortcuts";
import { libraryLabels, useStore } from "../store";
import * as api from "../api";
import { fmtSize, sessionTitle, terminals } from "../util";
import { leaves } from "../layout";
import { startPaneDrag } from "../paneDrag";
import { dockTab, floatTab, focusWindow, useDetached } from "../floating";

import { useDesktopMenu } from "./useDesktopMenu";
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from "./liquid-glass/glass-button-group";
import {
  GlassDropdownMenu, GlassDropdownMenuContent, GlassDropdownMenuItem, GlassDropdownMenuTrigger,
} from "./liquid-glass/glass-dropdown-menu";
import { GlassMenu, GlassMenuContent, GlassMenuItem, GlassMenuSeparator, GlassMenuTrigger } from "./liquid-glass/glass-menu";
import "./topbarGlass.css";
import {
  Activity,
  Layers,
  AppWindow,
  PanelsTopLeft,
  Folder,
  PanelBottom,
  Minimize2, Maximize2,
  EyeOff,
  ChevronDown,
  ArrowDownUp,
  Columns2,
  FileCode,
  PanelLeft,
  Plus,
  Search,
  SquareTerminal,
  Settings,
  X,
} from "lucide-react";
import { isMac } from "../util";

const win = getCurrentWindow();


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
  const { terminalFocus, libraryPage, showLibrary, tabs, toggleSidebar, openTool, setFilesMode, view, sideMode, sidebar } = useStore();
  const palette = useShortcutLabel("palette");
  const detached = useDetached();
  const library = view === "library";
  const monitoring = !terminalFocus && sidebar && sideMode === "monitor";
  const docked = !terminalFocus && activeId && view === "terminal" && sessions.find(s => s.id === activeId)?.fileMode === "dock";
  // Manual activation keeps arrow keys local to the tab strip. Enter or
  // Space selects a session, while tabbing onward reaches its close control.
  function tabProps(selected: boolean, first: boolean, activate: () => void) {
    return {
      role: "tab",
      "aria-selected": selected,
      "aria-controls": "session-panel",
      tabIndex: selected || (first && library) ? 0 : -1,
      onKeyDown(event: React.KeyboardEvent) {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const items = Array.from(tabRef.current!.querySelectorAll<HTMLElement>('[role="tab"]'));
        const index = items.indexOf(event.currentTarget as HTMLElement);
        switch (event.key) {
          case "ArrowLeft": items[(index + items.length - 1) % items.length].focus(); break;
          case "ArrowRight": items[(index + 1) % items.length].focus(); break;
          case "Home": items[0].focus(); break;
          case "End": items[items.length - 1].focus(); break;
          case "Enter": case " ": if (!event.repeat) activate(); break;
          case "Escape":
            if (view === "terminal" && activeId) terminals.get(activeId)?.term.focus();
            else if (view === "sftp") document.querySelector<HTMLElement>(".files-card:not([hidden])")?.focus();
            else return;
            break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
      },
    };
  }
  function restoreTabFocus() {
    requestAnimationFrame(() => {
      const selected = tabRef.current?.querySelector<HTMLElement>('[role="tab"][tabindex="0"]');
      (selected ?? document.querySelector<HTMLElement>(".tb-tab-add"))?.focus();
    });
  }
  const lastFocused = useRef<string[]>([]);
  const tabRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A plain Tab belongs to the shell. Control-Tab leaves it for the strip.
    const cycle = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.key !== "Tab" || event.altKey || event.metaKey ||
          event.defaultPrevented || event.isComposing || tabRef.current?.closest("[inert]") ||
          document.querySelector('.modal-mask, [aria-modal="true"], [role="menu"]')) return;
      const items = Array.from(tabRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
      const current = items.findIndex(item => item.getAttribute("aria-selected") === "true");
      if (current < 0) return;
      event.preventDefault();
      event.stopPropagation();
      const next = items[(current + (event.shiftKey ? -1 : 1) + items.length) % items.length];
      next.focus();
      next.click();
    };
    window.addEventListener("keydown", cycle, true);
    return () => window.removeEventListener("keydown", cycle, true);
  }, []);
  useEffect(() => {
    if (activeId) {
      lastFocused.current = [
        activeId,
        ...lastFocused.current.filter((id) => id !== activeId && sessions.some((s) => s.id === id)),
      ];
    }
    tabRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, view, tabs]);
  const { menuProps } = useDesktopMenu<"new" | "sftp" | "transfers" | null>(null);
  const { open: txOpen, onOpenChange: setTxOpen } = menuProps("transfers");
  const active = sessions.find((s) => s.id === activeId) ?? null;
  const txActive = transfers.filter((t) => !t.done).length;
  const txDone = transfers.some((t) => t.done);

  // Keep failures, cancellations and skipped paths visible for review.
  const recent = [...transfers].reverse();
  const completed = (t: typeof transfers[number]) => t.done && !t.error && !t.skippedTotal;
  const finished = recent.filter(completed);
  const transferRow = (t: typeof transfers[number]) => {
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
          <TransferDetails transfer={t} close={() => setTxOpen(false)} />
        </div>
        {!t.done && (
          <AppButton quiet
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
          </AppButton>
        )}
      </div>
    );
  };

  const actions = <>
      <div className="tb-switch glass-ui">
        <GlassPopover open={txOpen} onOpenChange={setTxOpen}>
          <GlassPopoverTrigger className="tb-switch-btn tb-tx-btn" title="Transfers">
            <ArrowDownUp size={20} />{footer && "Transfers"}
            {txActive > 0 && <span className="tb-badge">{txActive}</span>}
          </GlassPopoverTrigger>
          <GlassPopoverContent className="transfer-popover" side={footer ? "top" : "bottom"} align={footer ? "start" : "end"} sideOffset={6}>
            <div className="tx-head">
              <GlassPopoverTitle>Transfers</GlassPopoverTitle>
              {txDone && (
                <AppButton className="btn-mini" onClick={clearTransfers}>
                  Clear completed
                </AppButton>
              )}
            </div>
            <div className="tx-list">
              {transfers.length === 0 && <div className="tx-empty">No transfers yet</div>}
              {recent.filter(t => !completed(t)).map(transferRow)}
              {finished.length > 0 && (
                <details className="tx-finished">
                  <summary>Completed ({finished.length})</summary>
                  {finished.map(transferRow)}
                </details>
              )}
            </div>
          </GlassPopoverContent>
        </GlassPopover>
      </div>

      <div className="app-preferences">
        {footer && <><img src={logo} alt="" /><strong>The Only SSH</strong></>}
        <AppButton className="tb-switch-btn" title="Settings" onClick={onOpenSettings}>
          <Settings size={19} />
        </AppButton>
      </div>
    </>;

  return (
    <div className="titlebar" data-tauri-drag-region>
      {/* Mount the title bar spacer with the drawer so only a sidebar toggle animates its width. */}
      <div key={active || library ? "drawer" : "welcome"} className="tb-brand" data-tauri-drag-region>
        {(active || library) && (
          <AppButton className="tb-switch-btn" title="Toggle sidebar" onClick={toggleSidebar}>
            <PanelLeft size={21} />
          </AppButton>
        )}

      </div>

      <AppButton className="library-tab" aria-pressed={library} title={library && !active ? "Back to welcome" : "Browse library"}
        onClick={() => library && !active ? useStore.getState().setView("terminal") : showLibrary(libraryPage)}>
        <Layers size={16} /><span>{library && !active ? "Back to welcome" : libraryLabels[libraryPage]}</span>
      </AppButton>
      <div className="tb-tabs" ref={tabRef} role={sessions.length ? "tablist" : undefined} aria-label={sessions.length ? "Sessions" : undefined}>
        {tabs.map((t, index) => {
          const ids = leaves(t);
          const selected = !library && view !== "sftp" && !!activeId && ids.includes(activeId);
          const focused = selected ? activeId : (lastFocused.current.find((id) => ids.includes(id)) ?? ids[0]);
          const s = sessions.find((x) => x.id === focused)!;
          const closeLabel = detached[s.id] ? "Bring tab back" : ids.length > 1 ? "Close focused pane" : "Close terminal";
          const activate = () => detached[s.id] ? focusWindow(s.id) : setActive(s.id);
          return (
            <div
              key={ids[0]}
              data-terminal-tab={s.id}
              onPointerDown={e => !detached[s.id] && startPaneDrag(e, s.id, true)}
              className={`tb-tab ${selected ? "active" : ""} ${detached[s.id] ? "away" : ""}`}
              title={sessionTitle(sessions, s)}
              onClick={activate}
            >
              <span className="session-select" {...tabProps(selected, index === 0, activate)}>
                {detached[s.id] ? <AppWindow size={16} /> : <span className={`dot ${s.connected ? "on" : ""}`} />}
                {(s.temporary ?? hosts.find(h => h.id === s.hostId))?.production && <strong className="prod-badge">PROD</strong>}
                <span className="tb-tab-name">
                  {sessionTitle(sessions, s)}
                  {ids.some((id) => sessions.find((x) => x.id === id)?.editing) ? " •" : ""}
                </span>
                {ids.length > 1 && <small title="Panes">{ids.length}</small>}
              </span>
              <AppButton quiet
                className="tb-tab-close"
                aria-label={`${closeLabel} · ${sessionTitle(sessions, s)}`}
                title={closeLabel}
                onClick={(e) => {
                  e.stopPropagation();
                  if (detached[s.id]) dockTab(s.id);
                  else if (e.detail === 0) void closeSession(s.id).then(restoreTabFocus);
                  else void closeSession(s.id);
                }}
              >
                {detached[s.id] ? <PanelsTopLeft size={16}/> : <X size={16} />}
              </AppButton>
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
              <span className="session-select" {...tabProps(view === "sftp" && s.id === activeId, false, () => setActive(s.id, "sftp"))}>
                <Folder size={15} />
                {(s.temporary ?? hosts.find(h => h.id === s.hostId))?.production && <strong className="prod-badge">PROD</strong>}
                <span className="tb-tab-name">SFTP · {sessionTitle(sessions, s)}</span>
              </span>
              <AppButton quiet
                className="tb-tab-close"
                aria-label={`Close SFTP tab · ${sessionTitle(sessions, s)}`}
                title="Close SFTP tab"
                onClick={(e) => {
                  e.stopPropagation();
                  setFilesMode("hidden", s.id);
                  if (e.detail === 0) restoreTabFocus();
                }}
              >
                <X size={16} />
              </AppButton>
            </div>
          ))}
      </div>

      <div className="tb-tab-add-wrap glass-ui">
        <GlassMenu {...menuProps("new")}>
          <GlassMenuTrigger className="tb-tab-add" aria-label="New terminal" title="New terminal">
            <Plus size={21} />
          </GlassMenuTrigger>
          <GlassMenuContent className="tb-menu" aria-label="New terminal">
            {active && !active.local && (
              <GlassMenuItem className="tb-menu-add" onSelect={() => {
                void connect(active.hostId, undefined, { reuse: false, reveal: revealConnection });
              }}>
                <Plus />
                <span className="tb-menu-name">New terminal on this host ({active.title})</span>
              </GlassMenuItem>
            )}
            <GlassMenuItem className="tb-menu-add" onSelect={() => {
              void connect("@local", undefined, { reuse: false });
            }}>
              <SquareTerminal /> Local Terminal
            </GlassMenuItem>
            {hosts.length > 0 && <GlassMenuSeparator />}
            {hosts.map(h => (
              <GlassMenuItem key={h.id} label={h.name} title={`${h.username}@${h.host}:${h.port}`}
                onSelect={() => { void connect(h.id, undefined, { reveal: revealConnection }); }}>
                <span className={`dot ${sessions.some(s => s.hostId === h.id && s.connected) ? "on" : ""}`} />
                <span className="tb-menu-name">{h.name}</span>
                <span className="tb-menu-addr">{h.host}</span>
              </GlassMenuItem>
            ))}
            <GlassMenuSeparator />
            <GlassMenuItem className="tb-menu-add" onSelect={() => openDialog({ mode: "new", host: null })}>
              <Plus /> New Connection…
            </GlassMenuItem>
            <GlassMenuItem title="Edit local SSH config" onSelect={onOpenConfig}>
              <FileCode /> Edit SSH Config
            </GlassMenuItem>
          </GlassMenuContent>
        </GlassMenu>
      </div>

      <div className="tb-fill" data-tauri-drag-region />

      {active && view === "terminal" && <AppButton quiet className="tb-switch-btn" aria-pressed={terminalFocus}
        title={terminalFocus ? "Restore layout" : "Focus terminal"}
        onClick={() => useStore.setState({ terminalFocus: !terminalFocus })}>
        {terminalFocus ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}
      </AppButton>}
      {!library && active && !active.local && (
        <>
          <div className="tb-files-tools glass-ui">
            <GlassDropdownMenu {...menuProps("sftp")}>
              <GlassButtonGroup aria-label="SFTP controls">
                <GlassButtonGroupItem title="Toggle SFTP" aria-label="Toggle SFTP" aria-pressed={!!docked || view === "sftp"}
                  onClick={() => setFilesMode(docked || view === "sftp" ? "hidden" : active.fileMode === "tab" ? "tab" : "dock")}>
                  <Folder /><span className="tb-sftp-caption">SFTP</span>
                </GlassButtonGroupItem>
                <GlassButtonGroupSeparator />
                <GlassDropdownMenuTrigger asChild>
                  <GlassButtonGroupItem title="SFTP view" aria-label="SFTP view">
                    <ChevronDown />
                  </GlassButtonGroupItem>
                </GlassDropdownMenuTrigger>
              </GlassButtonGroup>
              <GlassDropdownMenuContent className="tb-files-menu" aria-label="SFTP view" align="end">
                <GlassDropdownMenuItem onSelect={() => setFilesMode("dock")}>
                  <PanelBottom /> Dock Below Terminal
                </GlassDropdownMenuItem>
                <GlassDropdownMenuItem onSelect={() => setFilesMode("tab")}>
                  <Maximize2 /> Open in SFTP Tab
                </GlassDropdownMenuItem>
                <GlassDropdownMenuItem onSelect={() => setFilesMode("hidden")}>
                  <EyeOff /> Hide SFTP
                </GlassDropdownMenuItem>
              </GlassDropdownMenuContent>
            </GlassDropdownMenu>
          </div>
          {view !== "sftp" && <AppButton className="tb-switch-btn monitor-switch" aria-pressed={monitoring}
            title="Monitor" onClick={() => useStore.setState({ terminalFocus: false, sidebar: true, sideMode: monitoring ? "recent" : "monitor", view: "terminal" })}>
            <Activity size={19} /><span>Monitor</span>
          </AppButton>}
        </>
      )}
      {active && view === "terminal" && <AppButton quiet className="tb-switch-btn" data-float
        title={detached[active.id] ? "Return tab to main window" : "Move tab to new window"}
        onClick={() => detached[active.id] ? dockTab(active.id) : void floatTab(active.id)}>
        {detached[active.id] ? <PanelsTopLeft size={19} /> : <AppWindow size={19} />}
      </AppButton>}
      {!library && active && !detached[active.id] && (
        <AppButton
          className="tb-switch-btn"
          title="Split terminal"
          onClick={() => openTool({ kind: "palette", query: "Split " })}
        >
          <Columns2 size={18} />
        </AppButton>
      )}
      {!footer && <AppButton
        className="tb-switch-btn"
        title={palette ? `Command palette (${palette})` : "Command palette"}
        onClick={event => openSearch(event.currentTarget)}
      >
        <Search size={19} />
      </AppButton>}
      {footer ? createPortal(actions, footer) : actions}

      {!isMac() && (
        <div className="tb-controls">
          <AppButton quiet className="tb-btn" title="Minimize" onClick={() => win.minimize()}>
            <svg width="10" height="10" viewBox="0 0 10 10">
              <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </AppButton>
          <AppButton quiet className="tb-btn" title="Maximize" onClick={() => win.toggleMaximize()}>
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
          </AppButton>
          <AppButton quiet className="tb-btn tb-close" title="Close" onClick={() => win.close()}>
            <svg width="10" height="10" viewBox="0 0 10 10">
              <path d="M1.5 1.5 L8.5 8.5 M8.5 1.5 L1.5 8.5" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </AppButton>
        </div>
      )}
    </div>
  );
}
