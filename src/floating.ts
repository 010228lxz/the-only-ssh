import { useHighlights } from "./highlights";
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { SerializeAddon } from "@xterm/addon-serialize";
import { leaves, type Pane } from "./layout";
import { useStore } from "./store";
import { terminals, b64ToBytes, writeTerm } from "./util";
import { adjustFontSize, useAppearance, applyWindowAppearance } from "./theme";
import { useShortcutsStore } from "./shortcuts";
import type { SessionInfo, TermDataPayload } from "./types";
import * as api from "./api";

const label = getCurrentWindow().label;
export const isDetached = label.startsWith("terminal-");
type Seed = { id: string; content: string; cols: number; rows: number };
type Preferences = {
  highlights: ReturnType<typeof useHighlights.getState>;
  appearance: ReturnType<typeof useAppearance.getState>;
  shortcuts: ReturnType<typeof useShortcutsStore.getState>;
};
type ToWindow =
  | { type: "init"; sessions: SessionInfo[]; active: string; tab: Pane; seeds: Seed[]; preferences: Preferences }
  | { type: "output"; payload: TermDataPayload }
  | { type: "paste"; id: string; text: string }
  | { type: "find"; id: string }
  | { type: "rename"; id: string; title: string }
  | { type: "preferences"; preferences: Preferences };
type ToMain =
  | { type: "ready" | "shown" | "dock" }
  | { type: "font"; delta: number }
  | { type: "resize"; id: string; cols: number; rows: number }
  | { type: "layout"; tab: Pane; active: string }
  | { type: "input"; id: string; data: string };

// Send in order, including the boundary between serialized scrollback and
// live output. No terminal data is put in storage or a window URL.
const maxQueuedOutput = 4 * 1024 * 1024;
function sender<T extends ToMain | ToWindow>(target: string, name: string, failed: () => void) {
  let tail = Promise.resolve();
  let queued = 0;
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    failed();
  }
  return (message: T) => {
    if (stopped) return;
    const size = message.type === "output" ? message.payload.data.length : 0;
    queued += size;
    // A stalled WebView must not accumulate unlimited copies of a busy
    // shell's output. Return it to the original, still live terminal.
    if (queued > maxQueuedOutput) return stop();
    tail = tail.then(async () => {
      if (!stopped) await emitTo(target, name, message);
      queued -= size;
    }).catch(stop);
  };
}

const native = (label: string, action: "open" | "close" | "focus", nearPointer = false) =>
  invoke<void>("terminal_window", { label, action, nearPointer });

interface Detached {
  label: string;
  tab: Pane;
  active: string;
  ids: string[];
  unlisten?: UnlistenFn;
  timer?: number;
  send: (message: ToWindow) => void;
  pending?: { chunks: TermDataPayload[]; size: number };
  ready: boolean;
}
const windows = new Map<string, Detached>();
export const useDetached = create<Record<string, string>>(() => ({}));
export const away = (id: string) => useDetached.getState()[id];
export const initialScreen = new Map<string, Seed>();

export function receiveOutput(payload: TermDataPayload) {
  const entry = windows.get(away(payload.session_id));
  if (entry?.pending) {
    entry.pending.size += payload.data.length;
    if (entry.pending.size > maxQueuedOutput) failed(entry.label);
    else entry.pending.chunks.push(payload);
  } else if (entry?.ready) entry.send({ type: "output", payload });
  writeTerm(payload.session_id, b64ToBytes(payload.data));
}

function preferences(): Preferences {
  return { highlights: useHighlights.getState(), appearance: useAppearance.getState(), shortcuts: useShortcutsStore.getState() };
}

function release(name: string, close: boolean, focus = false) {
  const item = windows.get(name);
  if (!item) return;
  windows.delete(name);
  clearTimeout(item.timer);
  item.unlisten?.();
  const next = { ...useDetached.getState() };
  for (const id of item.ids) delete next[id];
  useDetached.setState(next, true);
  const state = useStore.getState();
  if (focus && state.sessions.some(s => s.id === item.active)) state.setActive(item.active);
  if (close) void native(name, "close").catch(() => state.showToast("Close the detached window to finish docking."));
}

export function dockTab(id: string) {
  release(away(id), true, true);
}

export function focusWindow(id: string) {
  void native(away(id), "focus").catch(() => dockTab(id));
}

export function findInWindow(id: string) {
  const item = windows.get(away(id));
  if (!item) return;
  item.send({ type: "find", id });
  focusWindow(id);
}

// Use the foreground xterm so bracketed paste and the current shell's input
// mode apply to snippets and SFTP folder commands in either window.
export function insertInTerminal(id: string, text: string) {
  const item = windows.get(away(id));
  if (item?.ready && !item.timer) {
    item.send({ type: "paste", id, text });
    focusWindow(id);
    return;
  }
  if (item) dockTab(id);
  useStore.getState().setActive(id);
  const term = terminals.get(id)?.term;
  term?.paste(text);
  requestAnimationFrame(() => term?.focus());
}

function failed(name: string) {
  if (!windows.has(name)) return;
  release(name, true);
  useStore.getState().showToast("The terminal window is unavailable. Your session is still here.");
}

// Each empty write runs after previously queued bytes, before later bytes.
// Keep the original xterm mounted and reading while the other window owns input.
function screen(id: string): Promise<Seed> {
  const source = terminals.get(id);
  if (!source) return Promise.reject(new Error("Terminal unavailable"));
  return new Promise((resolve, reject) => {
    const { term } = source;
    term.write("", () => {
      try {
        const addon = new SerializeAddon();
        addon.activate(term);
        const content = addon.serialize();
        addon.dispose();
        resolve({ id, content, cols: term.cols, rows: term.rows });
      } catch (e) { reject(e); }
    });
  });
}

async function sendSnapshot(item: Detached) {
  const { ids, label: name, active, tab } = item;
  item.pending = { chunks: [], size: 0 };
  const seeds = await Promise.all(ids.map(screen));
  if (windows.get(name) !== item) return;
  const sessions = useStore.getState().sessions.filter(s => ids.includes(s.id))
    .map(({ id, title, hostId, latency, connected, local }) => ({ id, title, hostId, latency, connected, local }));
  item.send({ type: "init", active, tab, sessions, seeds, preferences: preferences() });
  for (const payload of item.pending.chunks) item.send({ type: "output", payload });
  item.pending = undefined;
  item.ready = true;
}

function handle(item: Detached, msg: ToMain) {
  if (windows.get(item.label) !== item) return;
  const state = useStore.getState();
  if (msg.type === "ready") {
    if (!item.pending) void sendSnapshot(item).catch(() => failed(item.label));
  } else if (msg.type === "dock") {
    release(item.label, true, true);
  } else if (msg.type === "shown") {
    clearTimeout(item.timer);
    item.timer = undefined;
  } else if (msg.type === "font") {
    adjustFontSize(msg.delta);
  } else if (msg.type === "layout") {
    if (!item.ids.includes(msg.active) || leaves(msg.tab).join() !== item.ids.join()) return;
    item.active = msg.active;
    const old = item.tab;
    item.tab = msg.tab;
    const selected = state.activeId && item.ids.includes(state.activeId) && state.view === "terminal";
    useStore.setState({
      tabs: state.tabs.map(tab => tab === old ? msg.tab : tab),
      ...(selected ? { activeId: msg.active } : {}),
    });
  } else if (msg.type === "input" && item.ids.includes(msg.id)) {
    void api.termWrite(msg.id, msg.data).catch(() => state.showToast("Could not write to this terminal."));
  } else if (msg.type === "resize" && item.ids.includes(msg.id)) {
    terminals.get(msg.id)?.term.resize(msg.cols, msg.rows);
    void api.termResize(msg.id, msg.cols, msg.rows).catch(() => {});
  }
}

export async function floatTab(sid: string, whole = true, nearPointer = false) {
  if (isDetached || away(sid)) return;
  const state = useStore.getState();
  const source = state.tabs.find(t => leaves(t).includes(sid));
  if (!source || state.restoring) return;
  const tab = whole ? source : sid;
  const ids = leaves(tab);
  if (ids.some(id => !state.sessions.some(s => s.id === id && s.connected))) {
    state.showToast("Reconnect or close disconnected panes before moving this tab.");
    return;
  }
  if (!whole && source !== sid) state.detachPane(sid);
  const name = "terminal-" + Array.from(crypto.getRandomValues(new Uint8Array(16)),
    b => b.toString(16).padStart(2, "0")).join("");
  const item: Detached = {
    label: name, ids, tab, active: sid, ready: false,
    send: sender(name, name + "-view", () => failed(name)),
  };
  windows.set(name, item);
  useDetached.setState(Object.fromEntries(ids.map(id => [id, name])));
  if (ids.includes(useStore.getState().activeId ?? "")) {
    const next = useStore.getState().tabs.flatMap(leaves).find(id => !away(id));
    if (next) state.setActive(next);
    else useStore.setState({ finding: false });
  }
  item.timer = window.setTimeout(() => failed(name), 15000);
  try {
    item.unlisten = await listen<ToMain>(name + "-main", e => handle(item, e.payload));
    if (!windows.has(name)) return item.unlisten();
    await native(name, "open", nearPointer);
    if (!windows.has(name)) await native(name, "close");
  } catch { failed(name); }
}

export function watchDetached() {
  const listener = listen<string>("terminal:returned", e => release(e.payload, false, true));
  const stop = useStore.subscribe((state, old) => {
    if (state.sessions === old.sessions && state.tabs === old.tabs) return;
    for (const item of windows.values()) {
      if (!state.tabs.includes(item.tab) || item.ids.some(id => !state.sessions.some(s => s.id === id && s.connected))) {
        release(item.label, true);
      } else if (item.ready && state.hosts !== old.hosts) {
        for (const id of item.ids) {
          const session = state.sessions.find(s => s.id === id);
          if (session && old.sessions.find(s => s.id === id)?.title !== session.title) {
            item.send({ type: "rename", id, title: session.title });
          }
        }
      }
    }
  });
  function update() {
    for (const item of windows.values()) {
      if (item.ready) item.send({ type: "preferences", preferences: preferences() });
    }
  }
  const appearance = useAppearance.subscribe(update);
  const keys = useShortcutsStore.subscribe(update);
  const highlights = useHighlights.subscribe(update);
  return () => {
    stop();
    appearance();
    keys();
    highlights();
    void listener.then(fn => fn());
    for (const name of windows.keys()) release(name, true);
  };
}

export const toMain = sender<ToMain>("main", label + "-main", () => void getCurrentWindow().close());

export function startDetached() {
  const listener = listen<ToWindow>(label + "-view", ({ payload: msg }) => {
    if (msg.type === "output") {
      writeTerm(msg.payload.session_id, b64ToBytes(msg.payload.data));
      return;
    }
    if (msg.type === "rename") {
      useStore.setState(s => ({
        sessions: s.sessions.map(x => x.id === msg.id ? { ...x, title: msg.title } : x),
      }));
      return;
    }
    if (msg.type === "find") {
      useStore.setState({ activeId: msg.id, finding: true });
      document.querySelector<HTMLInputElement>(".term-find input")?.select();
      return;
    }
    if (msg.type === "paste") {
      useStore.getState().setActive(msg.id);
      const term = terminals.get(msg.id)?.term;
      term?.paste(msg.text);
      term?.focus();
      return;
    }
    applyWindowAppearance(msg.preferences.appearance);
    if (msg.preferences.highlights) useHighlights.setState(msg.preferences.highlights, true);
    useShortcutsStore.setState(msg.preferences.shortcuts, true);
    if (msg.type === "init") {
      for (const seed of msg.seeds) initialScreen.set(seed.id, seed);
      useStore.setState({ sessions: msg.sessions, tabs: [msg.tab], activeId: msg.active });
    }
  });
  void listener.then(() => toMain({ type: "ready" }));
  const stop = useStore.subscribe((s, old) => {
    if (old.activeId && s.activeId && s.tabs.length && (s.tabs !== old.tabs || s.activeId !== old.activeId)) {
      toMain({ type: "layout", tab: s.tabs[0], active: s.activeId });
    }
  });
  return () => { stop(); void listener.then(fn => fn()); };
}
