import { useEffect, useRef, useState } from "react";
import { SearchAddon } from "@xterm/addon-search";
import { ChevronDown, ChevronUp, Columns2, Rows2, X, UnfoldHorizontal, ScanSearch } from "lucide-react";
import { directoryFromOSC, leaves, type Pane, type Branch } from "../layout";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { useStore } from "../store";
import { attachTerminal, detachTerminal, isMac, terminals, sessionTitle } from "../util";
import * as api from "../api";
import type { SessionInfo } from "../types";

const TERM_THEME = {
  background: "#13161B",
  foreground: "#e4e4e7",
  cursor: "#65baff",
  cursorAccent: "#13161B",
  selectionBackground: "rgba(10,132,255,0.35)",
  black: "#3a3a3c",
  red: "#ff6b6b",
  green: "#78e99a",
  yellow: "#ffd60a",
  blue: "#75c8ff",
  magenta: "#bf5af2",
  cyan: "#64d2ff",
  white: "#e4e4e7",
  brightBlack: "#929bae",
  brightRed: "#ff8a8a",
  brightGreen: "#5de374",
  brightYellow: "#ffe34d",
  brightBlue: "#8abcff",
  brightMagenta: "#d18cf5",
  brightCyan: "#8ee0ff",
  brightWhite: "#ffffff",
};

function copySelection(term: Terminal) {
  const sel = term.getSelection();
  if (!sel) return;
  navigator.clipboard
    .writeText(sel)
    .catch(() => useStore.getState().showToast("Copy failed: could not write to the system clipboard"));
}

function pasteClipboard(term: Terminal) {
  navigator.clipboard
    .readText()
    .then((t) => {
      if (t) term.paste(t);
    })
    .catch(() => useStore.getState().showToast("Paste failed: could not read the system clipboard"));
}

function TerminalView({ session, active }: { session: SessionInfo; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current!;
    const term = new Terminal({
      fontFamily: "SFMono-Regular, Menlo, Monaco, 'Cascadia Code', 'JetBrains Mono', Consolas, 'Courier New', monospace",
      fontSize: 15,
      lineHeight: 1.17,
      cursorBlink: false,
      scrollback: 8000,
      theme: TERM_THEME,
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
        r.cwd = path;
      }
      return true;
    });
    term.open(el);
    attachTerminal(session.id, term, fit, search);
    requestAnimationFrame(() => {
      try { fit.fit(); } catch { /* container not ready */ }
    });

    term.onData((d) => {
      api.termWrite(session.id, d).catch(() => {});
    });

    // Copy/paste key bindings (Windows Terminal conventions):
    // Ctrl+Shift+C/V always copy/paste; Ctrl+C copies when there is a selection and sends SIGINT otherwise;
    // Ctrl+V / Shift+Insert paste; Ctrl+Insert copies
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const key = e.key.toLowerCase();
      const mac = isMac();
      const ctrl = (e.ctrlKey || (mac && e.metaKey)) && !e.altKey;
      // preventDefault blocks the browser's native paste/copy events so they do not stack with term.paste and paste twice
      const handle = (fn: () => void) => {
        e.preventDefault();
        fn();
        return false;
      };
      if (ctrl && e.shiftKey && key === "c") return handle(() => copySelection(term));
      if (ctrl && e.shiftKey && key === "v") return handle(() => pasteClipboard(term));
      if (ctrl && !e.shiftKey && key === "c") {
        if (mac && e.metaKey) return handle(() => copySelection(term));
        if (term.hasSelection()) return handle(() => copySelection(term));
        return true;
      }
      if (ctrl && !e.shiftKey && key === "v") return handle(() => pasteClipboard(term));
      if (e.shiftKey && e.key === "Insert") return handle(() => pasteClipboard(term));
      if (ctrl && e.key === "Insert") return handle(() => copySelection(term));
      return true;
    });
    let resizeTimer: number | undefined;
    term.onResize(({ cols, rows }) => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        api.termResize(session.id, cols, rows).catch(() => {});
      }, 150);
    });

    const ro = new ResizeObserver(() => {
      if (el.offsetParent !== null && el.clientWidth > 0 && el.clientHeight > 0 && !el.closest("[inert]")) {
        try { fit.fit(); } catch { /* ignore */ }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      if (resizeTimer) window.clearTimeout(resizeTimer);
      detachTerminal(session.id);
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  useEffect(() => {
    if (active) {
      requestAnimationFrame(() => {
        const r = terminals.get(session.id);
        if (r) {
          try { r.fit.fit(); } catch { /* ignore */ }
          if (!document.querySelector(".modal-mask, .term-find")) {
            r.term.focus();
            ref.current?.closest("section")?.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        }
      });
    }
  }, [active, session.id]);

  return (
    <div
      ref={ref}
      className="term-host"
      onContextMenu={(e) => {
        e.preventDefault();
        const r = terminals.get(session.id);
        if (r) pasteClipboard(r.term);
      }}
    />
  );
}

function FindBar({ sid }: { sid: string }) {
  const [query, setQuery] = useState("");
  const [regex, setRegex] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [exact, setExact] = useState(false);
  const [status, setStatus] = useState("");
  const [invalid, setInvalid] = useState(false);
  const close = () => {
    useStore.setState({ finding: false });
    terminals.get(sid)?.term.focus();
  };
  useEffect(() => {
    const r = terminals.get(sid);
    const subscription = r?.search.onDidChangeResults(({ resultIndex, resultCount }) => {
      setStatus(resultIndex < 0 ? (resultCount ? "Many matches" : "No results") : `${resultIndex + 1} of ${resultCount}`);
    });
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
          matchBackground: "#694d28", matchOverviewRuler: "#e5ad56",
          activeMatchBackground: "#2562a6", activeMatchColorOverviewRuler: "#70bbff",
        },
      };
      if (direction === "prev") r.search.findPrevious(query, options);
      else r.search.findNext(query, options);
    } catch {
      r.search.clearDecorations();
      setInvalid(true);
    }
  };
  useEffect(() => { find("initial"); }, [sid, query, regex, wholeWord, exact]);
  return <div className="term-find" role="search" onKeyDown={e => {
    if (e.key === "Escape") close();
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) find(e.shiftKey ? "prev" : "next");
  }}>
    <ScanSearch size={15} />
    <input autoFocus placeholder="Find in terminal" value={query} onChange={e => setQuery(e.target.value)} />
    <span role="status">{query && (invalid ? "Invalid regex" : status)}</span>
    <button title="Match case" disabled={regex} aria-pressed={exact || regex} onClick={() => setExact(!exact)}>Aa</button>
    <button title="Whole word" aria-pressed={wholeWord} onClick={() => setWholeWord(!wholeWord)}>ab</button>
    <button title="Regular expression (case sensitive)" aria-pressed={regex} onClick={() => setRegex(!regex)}>.*</button>
    <button title="Previous match" onClick={() => find("prev")}><ChevronUp /></button>
    <button title="Next match" onClick={() => find("next")}><ChevronDown /></button>
    <button title="Close search" onClick={close}><X /></button>
  </div>;
}

type Box = { left: number; top: number; width: number; height: number };
function styleFor(box: Box) {
  return { left: box.left + "%", top: box.top + "%", width: box.width + "%", height: box.height + "%" };
}

// Compute geometry instead of nesting terminal components. A split, detach or
// close must never remount another session and lose its scrollback.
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
  const minWidth = Math.ceil(21800 / Math.min(...Array.from(boxes.values(), b => b.width)));
  const minHeight = Math.ceil(10800 / Math.min(...Array.from(boxes.values(), b => b.height)));
  return { boxes, dividers, minWidth, minHeight };
}

function PaneDivider({ branch, box }: { branch: Branch; box: Box }) {
  const right = branch.axis === "right";
  const resize = useStore(s => s.resizePane);
  const style = styleFor(box);
  if (right) {
    style.left = box.left + branch.ratio * box.width + "%";
    style.width = "6px";
  } else {
    style.top = box.top + branch.ratio * box.height + "%";
    style.height = "6px";
  }
  return <div className={`pane-divider ${branch.axis}`} style={style}
    role="separator" aria-orientation={right ? "vertical" : "horizontal"}
    onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
    onDoubleClick={() => resize(branch, .5)}
    onPointerMove={e => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const area = e.currentTarget.parentElement!.getBoundingClientRect();
      const ratio = right
        ? ((e.clientX - area.left) / area.width * 100 - box.left) / box.width
        : ((e.clientY - area.top) / area.height * 100 - box.top) / box.height;
      resize(branch, ratio);
    }}
  />;
}

function PaneHeader({ session }: { session: SessionInfo }) {
  const { sessions, closeSession, detachPane, splitPane } = useStore();
  return <div className="pane-title">
    <span className={`dot ${session.connected ? "on" : ""}`} />
    <span>{sessionTitle(sessions, session)}</span>
    <button title="Split right" onClick={() => splitPane("right")}><Columns2 /></button>
    <button title="Split down" onClick={() => splitPane("down")}><Rows2 /></button>
    <button title="Move pane to new tab" onClick={() => detachPane(session.id)}><UnfoldHorizontal /></button>
    <button title="Close pane" onClick={() => closeSession(session.id)}><X /></button>
  </div>;
}

function RestoreDirectory({ session }: { session: SessionInfo }) {
  const [hidden, setHidden] = useState(false);
  const path = session.restoreCwd;
  if (!path || hidden || !path.startsWith("/") || /[\x00-\x1f\x7f-\x9f]/.test(path)) return null;
  return <div className="term-banner">
    <span title={path}>{path}</span>
    <button className="btn-mini" title="Insert a quoted cd command for review" onClick={() => {
      const r = terminals.get(session.id);
      r?.term.paste("cd -- '" + path.replaceAll("'", "'\\''") + "'");
      r?.term.focus();
      setHidden(true);
    }}>Insert cd</button>
    <button className="btn-mini" onClick={() => setHidden(true)}>Dismiss</button>
  </div>;
}

export default function TerminalArea() {
  const { tabs, sessions, activeId, setActive, closeSession, reconnect, connecting, finding, view } = useStore();
  const tab = tabs.find(t => activeId && leaves(t).includes(activeId));
  if (!tab) return null;
  const { boxes, dividers, minWidth, minHeight } = positions(tab);
  return <div className="terminal-card">
    <div className="pane-scroll"><div className="pane-grid" style={{ minWidth, minHeight }}>
      {sessions.map(s => {
        const box = boxes.get(s.id);
        const active = s.id === activeId;
        const reconnecting = connecting.includes(s.id);
        return <section key={s.id} className={`terminal-pane ${active ? "focused" : ""} ${dividers.length ? "split" : ""}`}
          style={box ? styleFor(box) : { display: "none" }}
          onMouseDownCapture={() => { if (!active) setActive(s.id); }}
          onFocusCapture={() => { if (!active) setActive(s.id); }}>
          {dividers.length > 0 && <PaneHeader session={s} />}
          {!s.connected ? <div className="term-banner">
            <span title={s.closedMessage ?? undefined}>{s.closedReason === "remote_closed" ? "Session ended" :
              s.closedReason === "internal_error" ? "Connection failed unexpectedly" : "Connection lost"}</span>
            {s.retry && <button className="btn-mini" onClick={() => useStore.getState().patchSession(s.id,{retry:undefined})}>
              Stop retry {s.retry.attempt}/5</button>}
            <button className="btn-mini" disabled={reconnecting || !!s.retry?.running} onClick={() => reconnect(s.id)}>
              {reconnecting || s.retry?.running ? "Reconnecting…" : s.local ? "New Shell" : "Reconnect"}
            </button>
            <button className="btn-mini" onClick={() => closeSession(s.id)}>Close</button>
          </div> : <RestoreDirectory session={s} />}
          <div className="term-body"><TerminalView session={s} active={active && view === "terminal"} /></div>
        </section>;
      })}
      {dividers.map(({branch, box}, i) => <PaneDivider key={i} branch={branch} box={box} />)}
    </div></div>
    {finding && activeId && <FindBar key={activeId} sid={activeId} />}
  </div>;
}
