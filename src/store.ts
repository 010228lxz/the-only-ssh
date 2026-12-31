import { toast } from "@ui-sdk/react/toast";
import { clearChallenge, withChallenges } from "./challenge";
import { favorite } from "./favorites";
import { useAlerts } from "./alerts";
import { create } from "zustand";
import * as api from "./api";
import { errorMessage, toAppError, type AppError } from "./errors";
import { discardPending, normalizeGroup } from "./util";
import { forgetHostHistory } from "./history";
import { sessionEndpoint, sessionRoute } from "./sessionSafety";
import { createProgress } from "./connectionProgress";
import type {
  AcceptedKey,
  CloseReason,
  FileEntry,
  Host,
  MonitorStats,
  SessionInfo,
  Transfer,
  TransferInput,
} from "./types";

import { addPane, leaves, movePane, readSnippets, readWorkspaces, updateTabs, type PaneDrop,
  type Axis, type Branch, type Pane, type Snippet, type Split, type Workspace } from "./layout";

export const libraryLabels = {
  hosts: "Hosts", workspaces: "Workspaces", snippets: "Snippets", keys: "SSH Keys",
  dashboard: "Dashboard", operations: "Server Tools",
} as const;
export type LibraryPage = keyof typeof libraryLabels;
export type Tool =
  | { kind: "run"; group?: string; selected?: string[] }
  | { kind: "group" }
  | { kind: "broadcast"; live?: boolean }
  | { kind: "remoteSearch"; sid: string; query?: string }
  | { kind: "operations"; sid: string; page?: "Git" | "History" | "Tunnels" | "Docker" | "Services" | "Alerts" }
  | { kind: "sync" }
  | { kind: "palette"; query?: string }
  | { kind: "snippet"; edit?: Snippet }
  | { kind: "insert"; snippet: Snippet; sid: string }
  | { kind: "workspace"; edit?: Workspace };

export interface FilesState {
  back?: string[];
  forward?: string[];
  path: string;
  entries: FileEntry[];
  loading: boolean;
  error: string | null;
}

export interface DialogState {
  quick?: boolean;
  importConfig?: boolean;
  mode: "new" | "edit" | "auth";
  host: Host | null;
  options?: ConnectOptions;
  targetId?: string;
  targetPassword?: string;
}

/** A host key the user has to decide about before the connection continues. */
export interface HostKeyPrompt {
  kind: "unknown" | "changed";
  hostId: string;
  hostName: string;
  address: string;
  keyType: string;
  fingerprint: string;
  knownKeyType: string | null;
  knownFingerprint: string | null;
  password?: string;
  options: ConnectOptions;
}

export interface ConnectionLaunch {
  /** An interactive connection can reveal the new session in a view transition. */
  reveal?: (publish: () => void, origin?: { x: number; y: number }) => Promise<void>;
  /** Restore and recent host launches return to the selected profile on failure. */
  origin?: { x: number; y: number };
}

export interface ConnectOptions extends ConnectionLaunch {
  temporary?: Host;
  /** Switch to an already connected tab of the same host instead of opening another one (default). */
  reuse?: boolean;
  replaceId?: string;
  accept?: AcceptedKey;
  acceptFor?: string;
  hopPasswords?: Record<string, string>;
  automatic?: boolean;
  split?: Split;
  path?: string;
  cwd?: string;
  restoring?: boolean;
}

export interface MonitorState {
  stats: MonitorStats | null;
  cpuHist: number[];
  memHist: number[];
  rxHist: number[];
  txHist: number[];
  error: string | null;
  running: boolean;
}

const HIST_CAP = 60;
const push = (arr: number[], v: number) => [...arr.slice(-(HIST_CAP - 1)), v];

export const emptyMonitor = (): MonitorState => ({
  stats: null,
  cpuHist: [],
  memHist: [],
  rxHist: [],
  txHist: [],
  error: null,
  running: false,
});

interface Store {
  tabs: Pane[];
  tool: Tool | null;
  terminalFocus: boolean;
  sidebar: boolean;
  sideMode: "recent" | "monitor";
  imported?: string[];
  libraryPage: LibraryPage;
  showLibrary(page: LibraryPage): void;
  finding: boolean;
  reveal: string | null;
  connectionError: { hostId: string; error: AppError; options: ConnectOptions } | null;
  snippets: Snippet[];
  workspaces: Workspace[];
  restoring: { workspace: Workspace; opened: string[]; launch?: ConnectionLaunch; progress: ReturnType<typeof createProgress> } | null;
  openTool(tool: Tool | null): void;
  toggleSidebar(): void;
  splitPane(axis: Axis, hostId?: string): void;
  resizePane(branch: Branch, ratio: number): void;
  dropPane(sid: string, wholeTab: boolean, drop: PaneDrop): boolean;
  detachPane(sid: string): void;
  restore(workspace: Workspace, launch?: ConnectionLaunch): void;
  restoreNext(sid?: string): void;
  saveLibrary(key: "snippets", items: Snippet[]): boolean;
  saveLibrary(key: "workspaces", items: Workspace[]): boolean;
  hosts: Host[];
  hostsError: string | null;
  sessions: SessionInfo[];
  activeId: string | null;
  files: Record<string, FilesState>;
  transfers: Transfer[];
  dialog: DialogState | null;
  hostKey: HostKeyPrompt | null;
  /** Only one foreground connection can own the progress card and prompts. */
  connecting: { token: string; hostId: string; replaceId?: string; origin?: ConnectionLaunch["origin"]; progress: ReturnType<typeof createProgress> } | null;

  split: number;
  sidebarWidth: number;
  monCollapsed: boolean;
  view: "terminal" | "monitor" | "sftp" | "library";
  setFilesMode(mode: import("./types").FileMode, sid?: string): void;
  patchSession(sid: string, patch: Partial<Pick<SessionInfo,"fileSplit"|"follow"|"editing"|"tailFiles"|"showHidden"|"retry"|"closedMessage">>): void;
  // Monitor data is keyed by hostId: tabs of the same host share it and switching tabs does not reset it
  monitor: Record<string, MonitorState>;

  loadHosts(): Promise<void>;
  saveHost(h: Host): Promise<Host>;
  deleteHost(id: string): Promise<void>;
  connect(hostId: string, password?: string, opts?: ConnectOptions): Promise<boolean>;
  stopWaiting(): void;
  reconnect(sid: string): Promise<boolean>;
  confirmHostKey(replace: boolean): Promise<void>;
  cancelHostKey(): void;
  closeSession(sid: string): Promise<void>;
  setActive(sid: string, view?: Store["view"]): void;
  markClosed(sid: string, reason?: CloseReason, message?: string | null): void;
  listFiles(sid: string, path: string, direction?: "back" | "forward" | "refresh"): Promise<void>;
  upsertTransfer(t: TransferInput): void;
  clearTransfers(): void;
  openDialog(d: DialogState): void;
  closeDialog(): void;
  showToast(msg: string): void;
  setSplit(v: number): void;
  setSidebarWidth(v: number): void;
  toggleMonCollapsed(): void;
  setView(v: "terminal" | "monitor"): void;
  ingestStats(sid: string, stats: MonitorStats): void;
  setMonitorError(sid: string, error: string): void;
  resetMonitor(hostId: string, running: boolean): void;
}



// `term:closed` can arrive before `connect` has added the session to the store
const earlyClosed = new Map<string, { reason: CloseReason; message: string | null }>();

// Keep the route reserved through the actual IPC call, even after Stop Waiting.
// The visible connecting state also omits automatic reconnects.
const pendingRoutes = new Set<string[]>();
const savingHosts = new Set<string>();

function checkHostChange(state: Store, id: string, deleting = false) {
  if ([...pendingRoutes].some(route => route.includes(id))) {
    throw new Error("Wait for the pending connection to finish before changing this host.");
  }
  const inUse = state.sessions.some(s => {
    if (s.hostId === id) return !deleting;
    return state.hosts.find(h => h.id === s.hostId)?.jump_ids?.includes(id);
  });
  if (inUse) {
    throw new Error(deleting
      ? "Close the sessions using this jump host before deleting it."
      : "Close all sessions using this host before changing its address, port, username or route. You can also create a separate connection.");
  }
}

const savedSideW = Number(localStorage.getItem("linuxssh.sidebarWidth"));

function closedText(title: string, reason: CloseReason, message: string | null): string {
  switch (reason) {
    case "remote_closed":
      return `Session "${title}" ended`;
    case "internal_error":
      return `Connection to "${title}" failed unexpectedly${message ? `: ${message}` : ""}`;
    default:
      return `Connection to "${title}" lost${message ? `: ${message}` : ""}`;
  }
}

export const useStore = create<Store>((set, get) => ({
  tabs: [],
  tool: null,
  terminalFocus: false,
  sidebar: localStorage.getItem("linuxssh.sidebar") !== "0",
  sideMode: "recent",
  libraryPage: "hosts",
  showLibrary(libraryPage) {
    set({ imported: undefined, view: "library", libraryPage, sidebar: true, finding: false, tool: null });
  },
  finding: false,
  reveal: null,
  connectionError: null,
  snippets: readSnippets(),
  workspaces: readWorkspaces(),
  restoring: null,
  openTool(tool) {
    set({ tool, finding: false });
  },
  toggleSidebar() {
    if (get().terminalFocus) return set({ terminalFocus: false, sidebar: true });
    const sidebar = !get().sidebar;
    localStorage.setItem("linuxssh.sidebar", sidebar ? "1" : "0");
    set({ sidebar });
  },
  splitPane(axis, hostId) {
    const { sessions, activeId, connect } = get();
    const current = sessions.find(s => s.id === activeId);
    if (!current) return;
    void connect(hostId ?? current.hostId, undefined, {
      reuse: false, split: { from: current.id, axis },
    });
  },
  resizePane(branch, ratio) {
    set(s => ({ tabs: updateTabs(s.tabs, branch, { ...branch, ratio: Math.max(.1, Math.min(.9, ratio)) }) }));
  },
  dropPane(sid, wholeTab, drop) {
    const current = get().tabs;
    const tabs = movePane(current, sid, wholeTab, drop);
    if (tabs === current) return false;
    set({ tabs, activeId: sid, view: "terminal", finding: false, reveal: null });
    return true;
  },
  detachPane(sid) {
    get().dropPane(sid, false, { kind: "tab", index: get().tabs.length });
  },
  restore(workspace, launch) {
    if (get().restoring || get().connecting) return;
    if (workspace.panes.some(p => p.hostId !== "@local" && !get().hosts.some(h => h.id === p.hostId))) {
      get().showToast("A host in this workspace has been deleted. Save a new layout to replace it.");
      return;
    }
    set({ restoring: { workspace, opened: [], launch, progress: createProgress() }, tool: null, view: "terminal" });
    get().restoreNext();
  },
  // Only advance after a successful connection, including any host-key and
  // credential prompts. Existing tabs are never closed by workspace restore.
  restoreNext(sid) {
    const state = get().restoring;
    if (!state) return;
    const { workspace } = state;
    const opened = sid ? [...state.opened, sid] : state.opened;
    const pane = workspace.panes[opened.length];
    if (!pane) {
      set(s => ({ restoring: null, activeId: opened[workspace.active], sidebar: workspace.sidebar,
        view: workspace.fileFocus && workspace.panes[workspace.active].mode === "tab" ? "sftp" : "terminal",
        sessions: s.sessions.map(item => {
          const saved = workspace.panes[opened.indexOf(item.id)];
          return saved ? { ...item, fileSplit: saved.fileSplit ?? workspace.fileSplit, fileMode: saved.mode, follow: saved.follow } : item;
        }),
      }));
      return;
    }
    set({ restoring: { ...state, opened } });
    void get().connect(pane.hostId, undefined, {
      ...state.launch,
      reuse: false, restoring: true, path: pane.path, cwd: pane.cwd,
      split: pane.split && { ...pane.split, from: opened[pane.split.from] },
    });
  },
  saveLibrary(key, items) {
    try {
      localStorage.setItem("linuxssh." + key, JSON.stringify(items));
      set({ [key]: items });
      return true;
    } catch {
      get().showToast("Could not save to local storage. Check available space.");
      return false;
    }
  },
  hosts: [],
  hostsError: null,
  sessions: [],
  activeId: null,
  files: {},
  transfers: [],
  dialog: null,
  hostKey: null,
  connecting: null,

  split: 52,
  sidebarWidth: savedSideW >= 200 && savedSideW <= 440 ? savedSideW : 272,
  monCollapsed: false,
  view: "terminal",
  monitor: {},

  async loadHosts() {
    try {
      const hosts = (await api.listHosts()).map((h) => ({ ...h, group: normalizeGroup(h.group) }));
      set({ hosts, hostsError: null });
    } catch (e) {
      const msg = errorMessage(e);
      set({ hostsError: msg });
      get().showToast(msg);
    }
  },

  async saveHost(h) {
    if (savingHosts.has(h.id)) throw new Error("Wait for the previous change to finish.");
    if (h.id) {
      const current = get().hosts.find(x => x.id === h.id);
      if (!current) throw new Error("This host no longer exists.");
      if (sessionEndpoint(current) !== sessionEndpoint(h)) checkHostChange(get(), h.id);
      savingHosts.add(h.id);
    }
    let saved: Host;
    try {
      saved = await api.saveHost(h);
    } finally {
      savingHosts.delete(h.id);
    }
    const previous = get().hosts.find(x => x.id === saved.id);
    if (previous && sessionEndpoint(previous) !== sessionEndpoint(saved)) forgetHostHistory(saved.id);
    set((s) => {
      const idx = s.hosts.findIndex((x) => x.id === saved.id);
      const hosts = [...s.hosts];
      if (idx >= 0) hosts[idx] = saved;
      else hosts.push(saved);
      // Keep the titles of open tabs in sync after a rename
      const sessions = s.sessions.map((x) => (x.hostId === saved.id ? { ...x, title: saved.name } : x));
      return { hosts, sessions, hostsError: null };
    });
    return saved;
  },

  async deleteHost(id) {
    if (savingHosts.has(id)) throw new Error("Wait for the previous change to finish.");
    checkHostChange(get(), id, true);
    const sess = get().sessions.filter((x) => x.hostId === id);
    if (sess.some(s => s.editing)) throw new Error("Close the open file editor before deleting this host");
    // delete_host closes the sessions only after the profile was removed.
    savingHosts.add(id);
    try {
      await api.deleteHost(id);
      favorite(id,false);
      forgetHostHistory(id);
    } finally {
      savingHosts.delete(id);
    }
    sess.forEach((x) => discardPending(x.id));
    set((s) => {
      const sessions = s.sessions.filter((x) => x.hostId !== id);
      const files = { ...s.files };
      sess.forEach((x) => delete files[x.id]);
      const monitor = { ...s.monitor };
      delete monitor[id];
      return {
        view: s.view !== "library" && sess.some(x => x.id === s.activeId) ? "terminal" : s.view,
        tabs: sess.reduce((tabs, item) => updateTabs(tabs, item.id, null), s.tabs),
        hosts: s.hosts.filter((h) => h.id !== id),
        sessions,
        files,
        monitor,
        activeId: sess.some((x) => x.id === s.activeId)
          ? (sessions[sessions.length - 1]?.id ?? null)
          : s.activeId,
      };
    });
  },

  async connect(hostId, password, opts = {}) {
    const { reuse = true, replaceId, accept } = opts;
    const previous = get().sessions.find(s => s.id === replaceId);
    if (previous?.editing) {
      get().showToast("Copy your edits and close the editor before reconnecting");
      return false;
    }
    if (get().restoring && !opts.restoring) return false;
    const existing = get().sessions.find((x) => x.hostId === hostId && x.connected);
    if (reuse && !replaceId && existing && !password) {
      const activate = () => {
        if (!get().sessions.some(s => s.id === existing.id)) return;
        get().setActive(existing.id);
        set({ dialog: null, connectionError: null });
      };
      if (opts.origin && opts.reveal && existing.id !== get().activeId) await opts.reveal(activate, opts.origin);
      else activate();
      return true;
    }
    const temporary = opts.temporary ?? get().sessions.find(s=>s.hostId===hostId)?.temporary;
    if (temporary) opts = {...opts, temporary};
    const host = temporary ?? get().hosts.find((h) => h.id === hostId);
    const route = host ? sessionRoute(host) : [hostId];
    if (route.some(id => savingHosts.has(id))) {
      if (!opts.automatic) {
        if (opts.restoring) set({ restoring: null });
        get().showToast("Wait for the host change to finish before connecting.");
      }
      return false;
    }
    // Only one connection can own a host-key or credential sheet at a time.
    if (get().connecting || previous?.retry?.running) return false;
    if (previous && !opts.automatic) get().patchSession(previous.id, { retry: undefined });
    const local = hostId === "@local";
    const retry = previous?.retry;
    if (opts.automatic && (!previous || !retry || previous.connected)) return false;
    const restore = opts.restoring ? get().restoring : null;
    const attempt = { token: crypto.randomUUID(), hostId, replaceId, origin: opts.origin, progress: restore?.progress ?? createProgress() };
    pendingRoutes.add(route);
    const runningRetry = opts.automatic && retry ? { ...retry, running: true } : undefined;
    if (runningRetry && previous) {
      get().patchSession(previous.id, { retry: runningRetry });
    } else set({ connecting: attempt, connectionError: null });
    const currentAttempt = () => runningRetry
      ? get().sessions.some(x => x.id === replaceId && x.retry === runningRetry && !x.editing)
      : get().connecting === attempt;
    const path = opts.path || (replaceId && get().files[replaceId]?.path) || ".";
    let connectedId: string | undefined;
    try {
      const token = opts.automatic ? undefined : attempt.token;
      const start = () => api.connectHost(hostId, password, 80, 24, accept, opts.acceptFor, opts.hopPasswords, temporary, token);
      const r = local ? await api.openLocal() : token ? await withChallenges(token, currentAttempt, start) : await start();
      // One card and one reveal for the whole layout, even when its last
      // pane is a split or a local shell.
      const lastPane = restore && restore.opened.length + 1 === restore.workspace.panes.length;
      const ready = () => currentAttempt() && !earlyClosed.has(r.session_id)
        && (!restore || restore.opened.every(id => get().sessions.some(s => s.id === id && s.connected)));
      if (!opts.automatic && !get().dialog && (lastPane || (!restore && !local)) && ready()) {
        await attempt.progress.finish(ready, !!opts.origin);
      }
      if (opts.origin && host && currentAttempt() && earlyClosed.has(r.session_id)) {
        const closed = earlyClosed.get(r.session_id)!;
        earlyClosed.delete(r.session_id);
        discardPending(r.session_id);
        api.disconnect(r.session_id).catch(() => {});
        throw { kind: "session_closed", message: closed.message || "The connection closed before the terminal opened." };
      }
      const shouldReveal = restore ? lastPane && opts.origin : !local && !opts.split;
      const reveal = shouldReveal && !opts.automatic && !replaceId && ready() && opts.reveal;
      const publish = () => {
        if (!currentAttempt() || (replaceId && !get().sessions.some((x) => x.id === replaceId))) {
          // The tab was closed while the connection was being made: do not bring it back
          discardPending(r.session_id);
          earlyClosed.delete(r.session_id);
          api.disconnect(r.session_id).catch(() => {});
          return;
        }
        const { sessions, activeId } = get();
        const docked = sessions.some(s => s.id === activeId && s.fileMode === "dock");
        const session: SessionInfo = {
          id: r.session_id, local, temporary,
          hostId: r.host_id,
          title: get().hosts.find(h => h.id === r.host_id)?.name || r.title,
          latency: r.latency_ms,
          connected: true,
          restoreCwd: opts.cwd,
          fileMode: local ? "hidden" : previous?.fileMode ?? (docked ? "dock" : "hidden"),
          tailFiles: previous?.tailFiles,
          showHidden: previous?.showHidden, fileSplit: previous?.fileSplit, follow: previous?.follow,
        };
        set((s) => {
          const at = replaceId ? s.sessions.findIndex((x) => x.id === replaceId) : -1;
          const sessions =
            at >= 0 ? s.sessions.map((x, i) => (i === at ? session : x)) : [...s.sessions, session];
          const files = { ...s.files };
          if (replaceId) delete files[replaceId];
          if (!local) files[session.id] = { path, entries: [], loading: true, error: null };
          const tabs = addPane(s.tabs, session.id, opts.split, replaceId);
          if (opts.automatic) return { sessions, tabs, files, activeId: s.activeId === replaceId ? session.id : s.activeId };
          return { sessions, tabs,
            ...(reveal ? { connecting: null } : {}),
            activeId: session.id, dialog: null, files, view: "terminal", finding: false, reveal: null };
        });
        connectedId = session.id;
        if (reveal && restore) get().restoreNext(session.id);
      };
      if (reveal) await reveal(publish, opts.origin);
      else publish();
      if (!connectedId) return false;
      if (r.warning) get().showToast(r.warning);
      if (replaceId) {
        discardPending(replaceId);
        api.disconnect(replaceId).catch(() => {});
      }
      const early = earlyClosed.get(connectedId);
      if (early) {
        earlyClosed.delete(connectedId);
        get().markClosed(connectedId, early.reason, early.message);
        // Nothing can be listed on a connection that is already closed
        set((s) => ({
          files: {
            ...s.files,
            [r.session_id]: { path: ".", entries: [], loading: false, error: "The connection was closed" },
          },
        }));
      } else if (!local) {
        get().listFiles(connectedId, path);
      }
      return true;
    } catch (e) {
      if (!currentAttempt()) return false;
      const err = toAppError(e);
      if (opts.automatic && previous && retry) {
        const transient = ["timeout", "connect_failed", "session_closed", "io"].includes(err.kind);
        const next = transient && retry.attempt < 5
          ? { attempt: retry.attempt + 1, due: Date.now() + 2000 * 2 ** retry.attempt }
          : undefined;
        get().patchSession(previous.id, { retry: next, closedMessage: err.message });
        if (!next) get().showToast(`${previous.title} · Automatic reconnect stopped. ${err.message}`);
        return false;
      }
      // Trust is granted only for one exact verification attempt.
      const d = err.details ?? {};
      const hop = get().hosts.find(h => h.id === d.hop_id);
      const options = { ...opts, accept: undefined, acceptFor: hop?.id ?? hostId };
      // Keep an active credential prompt on a failed retry, even when the
      // launch animation originated on a Welcome workspace or host row.
      const retryCredential = err.kind === "auth_failed" && (hop || get().dialog?.mode === "auth");
      // A failed launch, however, can be corrected in the selected profile.
      if (opts.origin && host && !["host_key_unknown", "host_key_changed", "password_required"].includes(err.kind)
          && !retryCredential) {
        const editable = { ...options, acceptFor: undefined, hopPasswords: undefined };
        set({ dialog: { mode: "edit", host, options: editable },
          connectionError: { hostId, error: err, options: editable } });
        return false;
      }
      switch (err.kind) {
        case "host_key_unknown":
        case "host_key_changed":
          set({
            dialog: null,
            hostKey: {
              kind: err.kind === "host_key_unknown" ? "unknown" : "changed",
              hostId,
              hostName: hop?.name ?? host?.name ?? String(d.host ?? ""),
              address: `${String(d.host ?? host?.host ?? "")}:${String(d.port ?? host?.port ?? "")}`,
              keyType: String(d.key_type ?? "unknown"),
              fingerprint: String(d.fingerprint ?? ""),
              knownKeyType: d.known_key_type ? String(d.known_key_type) : null,
              knownFingerprint: d.known_fingerprint ? String(d.known_fingerprint) : null,
              password,
              options,
            },
          });
          break;
        case "password_required":
        case "auth_failed":
          if (host && !["agent","interactive"].includes((hop ?? host).auth) && (!(hop ?? host).mfa || err.kind==="password_required")) {
            set({ dialog: { mode: "auth", host: hop ?? host, options,
              ...(hop ? { targetId: hostId, targetPassword: password } : {}) },
              connectionError: err.kind === "auth_failed" ? { hostId, error: err, options } : null });
            break;
          }
          // A host may have been removed during the attempt.
          set({ connectionError: { hostId, error: err, options } });
          break;
        default:
          set({ connectionError: { hostId, error: err, options } });
      }
      return false;
    } finally {
      pendingRoutes.delete(route);
      // An edit started while the retry was in flight. Resume once the draft
      // is closed, without reviving retries stopped or replaced by the user.
      if (runningRetry && previous && get().sessions.some(x => x.id === previous.id && x.retry === runningRetry)) {
        get().patchSession(previous.id, { retry });
      }
      if (get().connecting === attempt) {
        set({ connecting: null });
        if (opts.restoring && connectedId) get().restoreNext(connectedId);
      }
    }
  },

  stopWaiting() {
    const current = get().connecting;
    if (current) clearChallenge(current.token);
    // The blocking SSH call can finish after dismissal. Its result will be
    // disconnected above and cannot consume a subsequent attempt's prompt.
    set({ connecting: null, restoring: null, connectionError: null, dialog: null });
  },

  reconnect(sid) {
    const sess = get().sessions.find((x) => x.id === sid);
    if (!sess) return Promise.resolve(false);
    return get().connect(sess.hostId, undefined, { reuse: false, replaceId: sid });
  },

  async confirmHostKey(replace) {
    const p = get().hostKey;
    if (!p) return;
    set({ hostKey: null });
    await get().connect(p.hostId, p.password, {
      ...p.options,
      reuse: false,
      accept: { fingerprint: p.fingerprint, replace },
    });
  },

  cancelHostKey() {
    set({ hostKey: null, restoring: null });
  },

  async closeSession(sid) {
    const editing=get().sessions.find(s => s.id === sid && s.editing);
    if (editing) {
      get().setActive(sid);
      get().setFilesMode(editing.fileMode==="tab"?"tab":"dock");
      get().showToast("Save or discard your file edits before closing this terminal");
      return;
    }
    await api.disconnect(sid).catch(() => {});
    discardPending(sid);
    earlyClosed.delete(sid);
    set((s) => {
      const sess = s.sessions.find((x) => x.id === sid);
      const sameTab = s.tabs.map(leaves).find(ids => ids.includes(sid));
      const sibling = sameTab?.find(id => id !== sid);
      const sessions = s.sessions.filter((x) => x.id !== sid);
      const files = { ...s.files };
      delete files[sid];
      const monitor = { ...s.monitor };
      if (sess && !sessions.some((x) => x.hostId === sess.hostId)) delete monitor[sess.hostId];
      return {
        sessions,
        files,
        monitor,
        tabs: updateTabs(s.tabs, sid, null),
        activeId: s.activeId === sid ? (sibling ?? sessions[sessions.length - 1]?.id ?? null) : s.activeId,
        finding: s.finding && s.activeId !== sid,
        view: s.view !== "library" && s.activeId === sid ? "terminal" : s.view,
      };
    });
  },

  patchSession(sid, patch) {
    set(s => ({ sessions: s.sessions.map(x => x.id === sid ? { ...x, ...patch } : x) }));
  },
  setFilesMode(mode, sid = get().activeId ?? "") {
    if (get().sessions.find(x => x.id === sid)?.local) return;
    set(s => ({
      sessions: s.sessions.map(x => x.id === sid ? { ...x, fileMode: mode } : x),
      ...(sid === s.activeId ? { terminalFocus: false, view: mode === "tab" ? "sftp" : "terminal", finding: false } : {}),
    }));
  },
  setActive(sid, view = "terminal") {
    set({ activeId: sid, finding: false, view, reveal: null });
  },

  markClosed(sid, reason = "connection_lost", message = null) {
    const sess = get().sessions.find((x) => x.id === sid);
    if (!sess) {
      // Closing a session on purpose needs no record: nothing will ask for it
      if (reason !== "user") earlyClosed.set(sid, { reason, message });
      return;
    }
    const retry = reason === "connection_lost" && !sess.local && get().hosts.find(h => h.id === sess.hostId)?.auto_reconnect
      ? { attempt: 1, due: Date.now() + 2000 } : undefined;
    set((s) => ({
      sessions: s.sessions.map((x) =>
        x.id === sid ? { ...x, retry, connected: false, closedReason: reason, closedMessage: message } : x
      ),
    }));
    if (reason !== "user") get().showToast(closedText(sess.title, reason, message));
  },

  async listFiles(sid, path, direction) {
    const previous = get().files[sid];
    if (!previous) return;
    // Background upload refreshes must neither replace a pending navigation
    // nor put the file list into a loading state that would block more drops.
    const refreshing = direction === "refresh";
    if (refreshing && (previous.loading || previous.path !== path)) return;
    set((s) => ({
      files: {
        ...s.files,
        [sid]: { ...previous, loading: !refreshing, error: null },
      },
    }));
    const request = get().files[sid];
    try {
      const r = await api.sftpList(sid, path);
      if (get().files[sid] !== request) return;
      if (refreshing && (r.path !== path || !get().sessions.some(s => s.id === sid && s.connected))) return;
      let { back = [], forward = [] } = previous;
      if (!previous.loading && !previous.error && previous.path !== r.path) {
        back = direction === "back" ? back.slice(0, -1) : [...back.slice(-99), previous.path];
        forward = direction === "back" ? [...forward, previous.path]
          : direction === "forward" ? forward.slice(0, -1) : [];
      }
      set((s) => ({
        files: { ...s.files, [sid]: { path: r.path, entries: r.entries, loading: false, error: null, back, forward } },
      }));
      if (r.skipped > 0) {
        get().showToast(
          `${r.skipped} item${r.skipped === 1 ? "" : "s"} with names that are not valid UTF-8 ${r.skipped === 1 ? "is" : "are"} not shown`
        );
      }
    } catch (e) {
      if (get().files[sid] !== request) return;
      if (!previous.loading && !previous.error) {
        set(s => ({ files: { ...s.files, [sid]: previous } }));
        get().showToast(errorMessage(e));
        return;
      }
      set((s) => ({
        files: {
          ...s.files,
          [sid]: { ...(s.files[sid] ?? { path, entries: [] }), loading: false, error: errorMessage(e) },
        },
      }));
    }
  },

  upsertTransfer(t) {
    set((s) => {
      const idx = s.transfers.findIndex((x) => x.taskId === t.taskId);
      const transfers = [...s.transfers];
      const now = Date.now();
      if (idx >= 0) {
        const old = transfers[idx];
        // Smooth the instantaneous speed exponentially so jittery progress events do not make the number jump
        let speed = old.speed;
        if (!t.done && now - old.updatedAt >= 50) {
          const inst = Math.max(0, (t.transferred - old.transferred) / ((now - old.updatedAt) / 1000));
          speed = old.speed > 0 ? old.speed * 0.65 + inst * 0.35 : inst;
        }
        const updated = {
          ...t,
          route: t.route ?? old.route,
          transferred: t.done && !t.error ? t.transferred : t.transferred || old.transferred,
          total: t.total || old.total,
          speed: t.done ? 0 : speed,
          updatedAt: now,
        };
        // Long-running tasks may be older than the retained history.
        if (t.done && idx < transfers.length - 50) {
          transfers.splice(idx, 1);
          transfers.push(updated);
        } else transfers[idx] = updated;
      } else {
        transfers.push({ ...t, speed: 0, updatedAt: now });
      }
      return { transfers: transfers.filter((t, i) => !t.done || i >= transfers.length - 50) };
    });
  },

  clearTransfers() {
    set((s) => ({ transfers: s.transfers.filter((t) => !t.done) }));
  },

  openDialog(d) {
    set({ dialog: d, connectionError: null, finding: false, tool: null });
  },
  closeDialog() {
    set({ dialog: null, connectionError: null, restoring: null });
  },

  showToast(msg) {
    toast(msg, { duration: 4000 });
  },

  setSplit(v) {
    const id = get().activeId;
    if (id) get().patchSession(id, { fileSplit: Math.min(80, Math.max(25, v)) });
  },

  setSidebarWidth(v) {
    const w = Math.min(440, Math.max(200, Math.round(v)));
    localStorage.setItem("linuxssh.sidebarWidth", String(w));
    set({ sidebarWidth: w });
  },

  toggleMonCollapsed() {
    set((s) => ({ monCollapsed: !s.monCollapsed }));
  },

  setView(v) {
    if (v !== "terminal" && get().sessions.find(x => x.id === get().activeId)?.local) return;
    set({ view: v, finding: false });
  },

  ingestStats(sid, stats) {
    const session = get().sessions.find(x => x.id === sid);
    if (!session?.connected || session.local) return;
    const { hostId } = session;
    const message = useAlerts.getState().check(hostId, stats);
    if (message) get().showToast(`${session.title} · ${message}`);
    set((s) => {
      const m = s.monitor[hostId] ?? emptyMonitor();
      return {
        monitor: {
          ...s.monitor,
          [hostId]: {
            ...m,
            stats,
            error: null,
            running: true,
            cpuHist: push(m.cpuHist, stats.cpu),
            memHist: push(m.memHist, stats.mem_total ? (stats.mem_used / stats.mem_total) * 100 : 0),
            rxHist: push(m.rxHist, stats.rx_rate),
            txHist: push(m.txHist, stats.tx_rate),
          },
        },
      };
    });
  },

  setMonitorError(sid, error) {
    const hostId = get().sessions.find((x) => x.id === sid)?.hostId;
    if (!hostId) return;
    set((s) => ({
      monitor: {
        ...s.monitor,
        [hostId]: { ...emptyMonitor(), error },
      },
    }));
  },

  resetMonitor(hostId, running) {
    if (!running && !get().monitor[hostId]) return;
    set((s) => ({
      monitor: {
        ...s.monitor,
        [hostId]: { ...emptyMonitor(), running },
      },
    }));
  },
}));
