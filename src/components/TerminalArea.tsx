import { decorateTerminal } from "../terminalHighlights";
import { useOutputRules } from "../outputRules";
import {watchHistory} from "../history";
import { AppButton } from "./AppButton";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SearchAddon } from "@xterm/addon-search";
import { ChevronDown, ChevronUp, Columns2, Rows2, X, UnfoldHorizontal, Search, CaseSensitive, WholeWord, Regex, Radio, Square } from "lucide-react";
import { directoryFromOSC, leaves, type Pane, type Branch } from "../layout";
import { startPaneDrag } from "../paneDrag";
import { away, dockTab, focusWindow, initialScreen, isDetached, toMain, useDetached } from "../floating";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { useStore } from "../store";
import { attachTerminal, detachTerminal, terminals, sessionTitle } from "../util";
import { pasteInput, stopBroadcast, useBroadcast, writeInput } from "../broadcast";
import { actionFor, keyCombination, useShortcutLabel } from "../shortcuts";
import * as api from "../api";
import type { SessionInfo } from "../types";

import { rendererTheme, terminalFont, useAppearance } from "../theme";

// Serialize clipboard access across panes so an immediate paste sees the
// finished selection. Never cache clipboard contents in the session store.
let clipboardReady: Promise<void> | undefined;

function queueClipboard(action: () => Promise<void>, message: string) {
  const job = (clipboardReady ?? Promise.resolve()).then(action);
  clipboardReady = job;
  // If a copy fails, skip any paste already waiting on it to avoid sending
  // stale clipboard text. The next independent gesture can try again.
  const finish = () => {
    if (clipboardReady === job) clipboardReady = undefined;
  };
  void job.then(finish, () => {
    finish();
    useStore.getState().showToast(message);
  });
}

function copySelection(term: Terminal) {
  const text = term.getSelection();
  if (!text) return;
  queueClipboard(() => invoke<void>("plugin:clipboard-manager|write_text", { text }),
    "Could not copy the terminal selection.");
}

function pasteClipboard(term: Terminal, sid: string) {
  const group = useBroadcast.getState();
  const focused = () => {
    const state = useStore.getState();
    return document.activeElement === term.textarea && state.activeId === sid &&
      !away(sid) && state.sessions.some(s => s.id === sid && s.connected);
  };
  queueClipboard(async () => {
    if (!focused()) return;
    const text = await invoke<string>("plugin:clipboard-manager|read_text");
    // The user may have changed tabs or closed the pane during the read.
    if (!text || !focused() || group !== useBroadcast.getState()) return;
    term.clearSelection();
    pasteInput(sid, text);
  }, "Could not paste text from the clipboard.");
}

function TerminalView({ session, active, visible }: { session: SessionInfo; active: boolean; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current!;
    const appearance = useAppearance.getState();
    const seed = initialScreen.get(session.id);
    let initializing = !!seed;
    const term = new Terminal({
      ...(seed && { cols: seed.cols, rows: seed.rows }),
      fontFamily: terminalFont(appearance.fontFamily),
      fontSize: appearance.fontSize,
      lineHeight: appearance.lineHeight,
      cursorBlink: false,
      scrollback: 8000,
      theme: rendererTheme(appearance),
      allowTransparency: true,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon();
    term.loadAddon(search);
    term.parser.registerOscHandler(7, data => {
      const r = terminals.get(session.id);
      if (r) {
        const path = directoryFromOSC(data);
        const st = useStore.getState();
        if (path && path !== r.cwd && st.sessions.find(s => s.id === session.id)?.follow &&
            path !== st.files[session.id]?.path) void st.listFiles(session.id, path);
        if (r.cwd !== path) {
          r.cwd = path;
          window.dispatchEvent(new Event("terminal-directory"));
        }
      }
      return true;
    });
    if (!isDetached) watchHistory(term,session);
    term.open(el);
    if (seed) term.write(seed.content, () => {
      initializing = false;
      fitVisible();
      if (useStore.getState().activeId === session.id) term.focus();
      initialScreen.delete(session.id);
      if (!initialScreen.size) toMain({ type: "shown" });
    });
    attachTerminal(session.id, term, fit, search);

    // Only copy a completed mouse selection. Find also selects text in xterm.
    const finishSelection = (e: MouseEvent) => {
      if (e.button === 0) copySelection(term);
    };
    const cancelSelection = () => window.removeEventListener("mouseup", finishSelection);
    const startSelection = (e: MouseEvent) => {
      if (e.button === 2) {
        // Reserve the secondary button for paste, including in mouse-aware TUIs.
        e.preventDefault();
        e.stopPropagation();
        term.focus();
      } else if (e.button === 0) {
        // A drag may end outside the original pane.
        window.addEventListener("mouseup", finishSelection, { once: true });
      }
    };
    const rightClick = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation(); // Skip xterm's native menu and textarea repositioning.
      if (e.button !== 2 && !e.ctrlKey) return; // Ignore keyboard menu requests.
      term.focus();
      pasteClipboard(term, session.id);
    };
    const nativePaste = (e: ClipboardEvent) => {
      if (!useBroadcast.getState().live) return;
      e.preventDefault();
      e.stopPropagation();
      const text = e.clipboardData?.getData("text/plain");
      if (text) pasteInput(session.id, text);
    };
    el.addEventListener("paste", nativePaste, true);
    el.addEventListener("mousedown", startSelection, true);
    el.addEventListener("contextmenu", rightClick, true);
    window.addEventListener("blur", cancelSelection);

    // xterm also sends device reports, focus changes and mouse coordinates.
    // Only keys from the user can be mirrored to other SSH sessions.
    let key: string | undefined;
    term.onKey(e => { key = e.key; });
    term.onData((d) => {
      const typed = key === d;
      key = undefined;
      if (initializing || away(session.id)) return;
      if (isDetached) toMain({type:"input", id: session.id, data:d});
      else writeInput(session.id, d, typed);
    });

    // Read the current bindings here so remapping never remounts a terminal.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const action = actionFor(e, "terminal");
      // Without a selection Ctrl+C must still reach the shell as an interrupt.
      const copy = action === "copy" || (term.hasSelection() && keyCombination(e) === "Ctrl+C");
      if (!copy && action !== "paste") return true;
      e.preventDefault(); // Avoid a second paste from the native browser event.
      if (copy) copySelection(term);
      else pasteClipboard(term, session.id);
      return false;
    });
    let resizeTimer: number | undefined;
    term.onResize(({ cols, rows }) => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (away(session.id)) return;
        if (isDetached) toMain({type:"resize", id: session.id, cols, rows});
        else api.termResize(session.id, cols, rows).catch(() => {});
      }, 150);
    });

    const fitVisible = () => {
      if (!initializing && !away(session.id) && el.offsetParent !== null && el.clientWidth && el.clientHeight && !el.closest(".term-region[inert]")) {
        fit.fit();
      }
    };
    const ro = new ResizeObserver(fitVisible);
    ro.observe(el);
    // Changing renderer options preserves scrollback, selection and the PTY.
    const unsubscribe = useAppearance.subscribe((next, last) => {
      if (next.palette !== last.palette || next.opacity !== last.opacity ||
          next.scheme !== last.scheme || next.synced !== last.synced) term.options.theme = rendererTheme(next);
      if (next.fontSize !== last.fontSize || next.fontFamily !== last.fontFamily || next.lineHeight !== last.lineHeight) {
        term.options.fontSize = next.fontSize;
        term.options.fontFamily = terminalFont(next.fontFamily);
        term.options.lineHeight = next.lineHeight;
        fitVisible();
      }
    });

    return () => {
      unsubscribe();
      cancelSelection();
      window.removeEventListener("blur", cancelSelection);
      el.removeEventListener("paste", nativePaste, true);
      el.removeEventListener("mousedown", startSelection, true);
      el.removeEventListener("contextmenu", rightClick, true);
      ro.disconnect();
      if (resizeTimer) window.clearTimeout(resizeTimer);
      detachTerminal(session.id);
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  // Only the active pane should announce streaming output. Enabling the
  // accessibility manager also rebuilds its rows from existing scrollback.
  const title = useStore(s => sessionTitle(s.sessions, s.sessions.find(x => x.id === session.id) ?? session));
  useEffect(() => {
    const term = terminals.get(session.id)?.term;
    if (!term) return;
    term.options.screenReaderMode = active && visible;
    term.textarea?.setAttribute("aria-label", "Terminal input · " + title);
  }, [active, visible, session.id, title]);

  const rules = useOutputRules(session.id);
  useEffect(() => {
    const term = terminals.get(session.id)?.term;
    if (term && visible) return decorateTerminal(term, rules, useStore.getState().showToast);
  }, [session.id, rules, visible]);

  useEffect(() => {
    if (active) {
      const frame = requestAnimationFrame(() => {
        const r = terminals.get(session.id);
        if (r) {
          if (away(session.id)) return;
          if (!document.querySelector(".modal-mask, .term-find, .tb-tabs [role=tab]:focus-visible, .files-card :is(input, textarea):focus")) {
            r.term.focus();
            ref.current?.closest("section")?.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        }
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [active, session.id]);

  return <div ref={ref} className="term-host" />;
}

export function FindBar({ sid }: { sid: string }) {
  const light = useAppearance(state => state.palette === "light");
  const [query, setQuery] = useState("");
  const [regex, setRegex] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [exact, setExact] = useState(false);
  const [result, setResult] = useState({ resultIndex: -1, resultCount: 0 });
  const [invalid, setInvalid] = useState(false);
  const close = () => {
    useStore.setState({ finding: false });
    terminals.get(sid)?.term.focus();
  };
  useEffect(() => {
    const r = terminals.get(sid);
    const subscription = r?.search.onDidChangeResults(setResult);
    return () => {
      subscription?.dispose();
      if (terminals.has(sid)) r?.search.clearDecorations();
    };
  }, [sid]);
  const find = (direction: "prev" | "next" | "initial") => {
    const r = terminals.get(sid);
    if (!r) return;
    setInvalid(false);
    if (!query) {
      r.search.clearDecorations();
      return;
    }
    try {
      if (regex) new RegExp(query);
      const options = {
        regex, wholeWord, caseSensitive: exact || regex, incremental: direction === "initial",
        decorations: {
          matchBackground: light ? "#ffe39f" : "#694d28", matchOverviewRuler: "#e5ad56",
          activeMatchBackground: light ? "#a4d6ff" : "#2562a6", activeMatchColorOverviewRuler: "#70bbff",
        },
      };
      if (direction === "prev") r.search.findPrevious(query, options);
      else r.search.findNext(query, options);
    } catch {
      r.search.clearDecorations();
      setInvalid(true);
    }
  };
  useEffect(() => { find("initial"); }, [sid, query, regex, wholeWord, exact, light]);
  const { resultIndex, resultCount } = result;
  const status = resultIndex < 0 ? (resultCount ? "Many matches" : "No results") : `${resultIndex + 1} of ${resultCount}`;
  const canNavigate = !!query && !invalid && resultCount > 0;
  return <div className="term-find" role="search" aria-label="Find in terminal" onMouseDown={e => {
    // Keep typing, Enter and Escape in the field after a pointer click.
    if ((e.target as Element).closest("button")) e.preventDefault();
  }} onKeyDown={e => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) find(e.shiftKey ? "prev" : "next");
  }}>
    <label className="term-find-field">
      <Search size={16} aria-hidden="true" />
      <input autoFocus aria-label="Find in terminal" placeholder="Find in terminal" spellCheck={false}
        autoCapitalize="off" autoComplete="off" aria-invalid={invalid}
        value={query} onChange={e => setQuery(e.target.value)} />
      <span role="status">{query && (invalid ? "Invalid regex" : status)}</span>
    </label>
    <div role="group" aria-label="Search options">
      <button title="Match case" disabled={regex} aria-pressed={exact || regex} onClick={() => setExact(!exact)}><CaseSensitive /></button>
      <button title="Whole word" aria-pressed={wholeWord} onClick={() => setWholeWord(!wholeWord)}><WholeWord /></button>
      <button title="Regular expression (case sensitive)" aria-pressed={regex} onClick={() => setRegex(!regex)}><Regex /></button>
    </div>
    <div role="group" aria-label="Matches">
      <button title="Previous match" disabled={!canNavigate} onClick={() => find("prev")}><ChevronUp /></button>
      <button title="Next match" disabled={!canNavigate} onClick={() => find("next")}><ChevronDown /></button>
    </div>
    <button title="Close search" onClick={close}><X /></button>
  </div>;
}

type Box = { left: number; top: number; width: number; height: number };
function styleFor(box: Box) {
  // Leave half a gutter on each side without changing the split coordinates.
  return {
    left: box.left + "%", top: box.top + "%",
    width: `calc(${box.width}% - var(--pane-gap))`,
    height: `calc(${box.height}% - var(--pane-gap))`,
  };
}

// Compute geometry instead of nesting terminal components. A split, detach or
// close must never remount another session and lose its scrollback.
function minExtent(pane: Pane, axis: Branch["axis"]): number {
  if (typeof pane === "string") return axis === "right" ? 240 : 128;
  const a = minExtent(pane.a, axis), b = minExtent(pane.b, axis);
  return pane.axis === axis ? Math.max(a / pane.ratio, b / (1 - pane.ratio)) : Math.max(a, b);
}

function positions(root: Pane) {
  const boxes = new Map<string, Box>();
  const dividers: { branch: Branch; box: Box }[] = [];
  function visit(p: Pane, box: Box) {
    if (typeof p === "string") {
      boxes.set(p, box);
      return;
    }
    const size = p.axis === "right" ? "width" : "height";
    const offset = p.axis === "right" ? "left" : "top";
    const part = box[size] * p.ratio;
    const next = box[offset] + part;
    dividers.push({ branch: p, box });
    visit(p.a, { ...box, [size]: part });
    visit(p.b, { ...box, [size]: box[size] - part, [offset]: next });
  }
  visit(root, { left: 0, top: 0, width: 100, height: 100 });
  const minWidth = Math.ceil(minExtent(root, "right"));
  const minHeight = Math.ceil(minExtent(root, "down"));
  return { boxes, dividers, minWidth, minHeight };
}

function PaneDivider({ branch, box }: { branch: Branch; box: Box }) {
  const right = branch.axis === "right";
  const resize = useStore(s => s.resizePane);
  const style = styleFor(box);
  if (right) {
    style.left = box.left + branch.ratio * box.width + "%";
    style.width = "var(--pane-gap)";
  } else {
    style.top = box.top + branch.ratio * box.height + "%";
    style.height = "var(--pane-gap)";
  }
  return <div className={`pane-divider ${branch.axis}`} style={style}
    role="separator" aria-orientation={right ? "vertical" : "horizontal"}
    title="Drag to resize · Double-click to center"
    onPointerDown={e => { if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId); }}
    onDoubleClick={() => resize(branch, .5)}
    onPointerMove={e => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const area = e.currentTarget.parentElement!.getBoundingClientRect();
      const ratio = right
        ? ((e.clientX - area.left) / area.width * 100 - box.left) / box.width
        : ((e.clientY - area.top) / area.height * 100 - box.top) / box.height;
      // Preserve enough space for every nested header. Otherwise the minimum
      // grid size grows as the pointer moves and the divider runs away.
      const extent = (right ? area.width * box.width : area.height * box.height) / 100;
      const min = minExtent(branch.a, branch.axis) / extent;
      const max = 1 - minExtent(branch.b, branch.axis) / extent;
      resize(branch, Math.max(min, Math.min(max, ratio)));
    }}
  />;
}

function PaneHeader({ session, broadcasting }: { session: SessionInfo; broadcasting: boolean }) {
  const { sessions, hosts, closeSession, detachPane, splitPane } = useStore();
  const badge = (session.temporary ?? hosts.find(h => h.id === session.hostId))?.production && <strong className="prod-badge">PROD</strong>;
  if (isDetached) return <div className="pane-title">
    <span className="dot on" />{badge}<span>{sessionTitle(sessions, session)}</span>
  </div>;
  return <div className="pane-title" onPointerDown={e => startPaneDrag(e, session.id, false)}
    title="Drag to an edge to split, the center to swap, or the tab bar to detach">
    {broadcasting ? <strong className="live-label"><Radio className="pane-broadcast" role="img" aria-label="Receiving live input" />Live input</strong>
      : <span className={`dot ${session.connected ? "on" : ""}`} />}
    {badge}<span>{sessionTitle(sessions, session)}</span>
    <button type="button" title="Split right" onClick={() => splitPane("right")}><Columns2 /></button>
    <button type="button" title="Split down" onClick={() => splitPane("down")}><Rows2 /></button>
    <button type="button" title="Move pane to new tab" onClick={() => detachPane(session.id)}><UnfoldHorizontal /></button>
    <button type="button" title="Close pane" onClick={() => closeSession(session.id)}><X /></button>
  </div>;
}

function LiveBroadcastBar({ ids }: { ids: string[] }) {
  const shortcut = useShortcutLabel("broadcast");
  const sessions = useStore(s => s.sessions);
  const names = sessions.filter(s => ids.includes(s.id)).map(s => sessionTitle(sessions, s)).join(" · ");
  return <div className="live-broadcast">
    <div className="broadcast-strip">
      <div role="status" className="broadcast-status">
        <Radio size={19} /> Broadcasting
      </div>
      <button type="button" className="broadcast-recipients" aria-haspopup="dialog"
        title={names} aria-label={`View ${ids.length} broadcast terminals`}
        onClick={() => useStore.getState().openTool({ kind: "broadcast", live: true })}>
        {ids.length} terminals <ChevronUp size={14} />
      </button>
      <span className="broadcast-names" title={names}>{names}</span>
      <button type="button" className="broadcast-stop" aria-label="Stop live broadcast" onClick={() => {
        stopBroadcast();
        const id = useStore.getState().activeId;
        if (id) terminals.get(id)?.term.focus();
      }}>
        <Square size={11} fill="currentColor" /> Stop {shortcut && <kbd>{shortcut}</kbd>}
      </button>
    </div>
  </div>;
}

function RestoreDirectory({ session }: { session: SessionInfo }) {
  const [hidden, setHidden] = useState(false);
  const path = session.restoreCwd;
  if (!path || hidden || !path.startsWith("/") || /[\x00-\x1f\x7f-\x9f]/.test(path)) return null;
  return <div className="term-banner">
    <span title={path}>{path}</span>
    <AppButton className="btn-mini" title="Insert a quoted cd command for review" onClick={() => {
      const r = terminals.get(session.id);
      r?.term.paste("cd -- '" + path.replaceAll("'", "'\\''") + "'");
      r?.term.focus();
      setHidden(true);
    }}>Insert cd</AppButton>
    <AppButton className="btn-mini" onClick={() => setHidden(true)}>Dismiss</AppButton>
  </div>;
}

export default function TerminalArea() {
  const { tabs, sessions, activeId, setActive, closeSession, reconnect, connecting, finding, view } = useStore();
  const tab = tabs.find(t => activeId && leaves(t).includes(activeId));
  const group = useBroadcast();
  const detached = useDetached(state => activeId ? state[activeId] : undefined);
  // A growing pane clamps its scrollbar before ResizeObserver runs. Fit
  // synchronously so xterm doesn't interpret that clamp as scrolling up.
  useLayoutEffect(() => {
    if (!tab || view !== "terminal" || detached) return;
    for (const sid of leaves(tab)) terminals.get(sid)?.fit.fit();
  }, [tab, view, detached, group.live]);
  if (!tab) return null;
  const { boxes, dividers, minWidth, minHeight } = positions(tab);
  return <div className="terminal-card">
    <div className="pane-scroll" style={detached ? {display:"none"} : undefined}><div className="pane-grid" style={{ minWidth, minHeight }}>
      {sessions.map(s => {
        const box = boxes.get(s.id);
        const active = s.id === activeId;
        const broadcasting = group.live && group.ids.includes(s.id);
        const reconnecting = connecting?.replaceId === s.id;
        return <section key={s.id} className={`terminal-pane ${active ? "focused" : ""} ${dividers.length ? "split" : ""}`}
          data-broadcast={broadcasting || undefined} data-pane-id={s.id}
          style={box ? styleFor(box) : { display: "none" }}
          onMouseDownCapture={() => { if (!active) setActive(s.id); }}
          onFocusCapture={() => { if (!active) setActive(s.id); }}>
          {box && (dividers.length > 0 || broadcasting) && <PaneHeader session={s} broadcasting={broadcasting} />}
          {!s.connected ? <div className="term-banner">
            <span title={s.closedMessage ?? undefined}>{s.closedReason === "remote_closed" ? "Session ended" :
              s.closedReason === "internal_error" ? "Connection failed unexpectedly" : "Connection lost"}</span>
            {s.retry && <AppButton className="btn-mini" onClick={() => useStore.getState().patchSession(s.id,{retry:undefined})}>
              Stop retry {s.retry.attempt}/5</AppButton>}
            <AppButton className="btn-mini" disabled={reconnecting || !!s.retry?.running} onClick={() => reconnect(s.id)}>
              {reconnecting || s.retry?.running ? "Reconnecting…" : s.local ? "New Shell" : "Reconnect"}
            </AppButton>
            <AppButton className="btn-mini" onClick={() => closeSession(s.id)}>Close</AppButton>
          </div> : <RestoreDirectory session={s} />}
          <div className="term-body"><TerminalView session={s} visible={!!box && view === "terminal" && !detached} active={active && view === "terminal" && !detached} /></div>
        </section>;
      })}
      {dividers.map(({branch, box}, i) => <PaneDivider key={i} branch={branch} box={box} />)}
    </div></div>
    {group.live && <LiveBroadcastBar ids={group.ids} />}
    {detached && activeId && <div className="window-placeholder">
      <strong>Terminal in another window</strong>
      <AppButton onClick={() => focusWindow(activeId)}>Show window</AppButton>
      <AppButton onClick={() => dockTab(activeId)}>Bring back</AppButton>
    </div>}
    {!isDetached && !detached && finding && activeId && <FindBar key={activeId} sid={activeId} />}
  </div>;
}
