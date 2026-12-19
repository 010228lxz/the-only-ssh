import { create } from "zustand";
import * as api from "./api";
import { errorMessage, toAppError } from "./errors";
import { discardPending, normalizeGroup } from "./util";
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

export interface FilesState {
  path: string;
  entries: FileEntry[];
  loading: boolean;
  error: string | null;
}

export interface DialogState {
  mode: "new" | "edit" | "auth";
  host: Host | null;
  /** The dead session that a successful connection replaces (reconnect in place). */
  replaceId?: string;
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
  replaceId?: string;
}

export interface ConnectOptions {
  /** Switch to an already connected tab of the same host instead of opening another one (default). */
  reuse?: boolean;
  replaceId?: string;
  accept?: AcceptedKey;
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
  hosts: Host[];
  hostsError: string | null;
  sessions: SessionInfo[];
  activeId: string | null;
  files: Record<string, FilesState>;
  transfers: Transfer[];
  dialog: DialogState | null;
  hostKey: HostKeyPrompt | null;
  /** Connections being made right now, keyed by the tab they replace or by `host:<id>`. */
  connecting: string[];
  toast: string | null;
  split: number;
  sidebarWidth: number;
  monCollapsed: boolean;
  view: "terminal" | "monitor";
  // Monitor data is keyed by hostId: tabs of the same host share it and switching tabs does not reset it
  monitor: Record<string, MonitorState>;

  loadHosts(): Promise<void>;
  saveHost(h: Host): Promise<Host>;
  deleteHost(id: string): Promise<void>;
  connect(hostId: string, password?: string, opts?: ConnectOptions): Promise<boolean>;
  reconnect(sid: string): Promise<boolean>;
  confirmHostKey(replace: boolean): Promise<void>;
  cancelHostKey(): void;
  closeSession(sid: string): Promise<void>;
  setActive(sid: string): void;
  markClosed(sid: string, reason?: CloseReason, message?: string | null): void;
  listFiles(sid: string, path: string): Promise<void>;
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
  setMonitorRunning(sid: string, running: boolean): void;
}

let toastTimer: number | undefined;

// `term:closed` can arrive before `connect` has added the session to the store
const earlyClosed = new Map<string, { reason: CloseReason; message: string | null }>();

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
  hosts: [],
  hostsError: null,
  sessions: [],
  activeId: null,
  files: {},
  transfers: [],
  dialog: null,
  hostKey: null,
  connecting: [],
  toast: null,
  split: 52,
  sidebarWidth: savedSideW >= 200 && savedSideW <= 440 ? savedSideW : 256,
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
    const saved = await api.saveHost(h);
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
    // Disconnect the host's online sessions first so no SSH channel or monitor is left behind
    const sess = get().sessions.filter((x) => x.hostId === id);
    await Promise.all(sess.map((x) => api.disconnect(x.id).catch(() => {})));
    await api.deleteHost(id);
    sess.forEach((x) => discardPending(x.id));
    set((s) => {
      const sessions = s.sessions.filter((x) => x.hostId !== id);
      const files = { ...s.files };
      sess.forEach((x) => delete files[x.id]);
      const monitor = { ...s.monitor };
      delete monitor[id];
      return {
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
    const existing = get().sessions.find((x) => x.hostId === hostId && x.connected);
    if (reuse && !replaceId && existing && !password) {
      set({ activeId: existing.id, dialog: null });
      return true;
    }
    const host = get().hosts.find((h) => h.id === hostId);
    // A repeated request for the same target (double click, repeated Enter) must not open a second session
    const key = replaceId ?? `host:${hostId}`;
    if (get().connecting.includes(key)) return false;
    set((s) => ({ connecting: [...s.connecting, key] }));
    try {
      const r = await api.connectHost(hostId, password, 80, 24, accept);
      if (replaceId && !get().sessions.some((x) => x.id === replaceId)) {
        // The tab was closed while the connection was being made: do not bring it back
        discardPending(r.session_id);
        earlyClosed.delete(r.session_id);
        api.disconnect(r.session_id).catch(() => {});
        return false;
      }
      const session: SessionInfo = {
        id: r.session_id,
        hostId: r.host_id,
        title: r.title,
        latency: r.latency_ms,
        connected: true,
      };
      set((s) => {
        const at = replaceId ? s.sessions.findIndex((x) => x.id === replaceId) : -1;
        const sessions =
          at >= 0 ? s.sessions.map((x, i) => (i === at ? session : x)) : [...s.sessions, session];
        const files = { ...s.files };
        if (replaceId) delete files[replaceId];
        files[session.id] = { path: ".", entries: [], loading: true, error: null };
        return { sessions, activeId: session.id, dialog: null, files };
      });
      if (replaceId) {
        discardPending(replaceId);
        api.disconnect(replaceId).catch(() => {});
      }
      const early = earlyClosed.get(session.id);
      if (early) {
        earlyClosed.delete(session.id);
        get().markClosed(session.id, early.reason, early.message);
        // Nothing can be listed on a connection that is already closed
        set((s) => ({
          files: {
            ...s.files,
            [session.id]: { path: ".", entries: [], loading: false, error: "The connection was closed" },
          },
        }));
      } else {
        get().listFiles(session.id, ".");
      }
      return true;
    } catch (e) {
      const err = toAppError(e);
      const d = err.details ?? {};
      switch (err.kind) {
        case "host_key_unknown":
        case "host_key_changed":
          set({
            dialog: null,
            hostKey: {
              kind: err.kind === "host_key_unknown" ? "unknown" : "changed",
              hostId,
              hostName: host?.name ?? String(d.host ?? ""),
              address: `${String(d.host ?? host?.host ?? "")}:${String(d.port ?? host?.port ?? "")}`,
              keyType: String(d.key_type ?? "unknown"),
              fingerprint: String(d.fingerprint ?? ""),
              knownKeyType: d.known_key_type ? String(d.known_key_type) : null,
              knownFingerprint: d.known_fingerprint ? String(d.known_fingerprint) : null,
              password,
              replaceId,
            },
          });
          break;
        case "password_required":
          if (host) set({ dialog: { mode: "auth", host, replaceId } });
          break;
        case "auth_failed":
          get().showToast(err.message);
          if (host) set({ dialog: { mode: "auth", host, replaceId } });
          break;
        default:
          get().showToast(err.message);
      }
      return false;
    } finally {
      set((s) => ({ connecting: s.connecting.filter((k) => k !== key) }));
    }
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
      reuse: false,
      replaceId: p.replaceId,
      accept: { fingerprint: p.fingerprint, replace },
    });
  },

  cancelHostKey() {
    set({ hostKey: null });
  },

  async closeSession(sid) {
    await api.disconnect(sid).catch(() => {});
    discardPending(sid);
    earlyClosed.delete(sid);
    set((s) => {
      const sess = s.sessions.find((x) => x.id === sid);
      const sessions = s.sessions.filter((x) => x.id !== sid);
      const files = { ...s.files };
      delete files[sid];
      const monitor = { ...s.monitor };
      if (sess && !sessions.some((x) => x.hostId === sess.hostId)) delete monitor[sess.hostId];
      return {
        sessions,
        files,
        monitor,
        activeId: s.activeId === sid ? (sessions[sessions.length - 1]?.id ?? null) : s.activeId,
      };
    });
  },

  setActive(sid) {
    set({ activeId: sid });
  },

  markClosed(sid, reason = "connection_lost", message = null) {
    const sess = get().sessions.find((x) => x.id === sid);
    if (!sess) {
      // Closing a session on purpose needs no record: nothing will ask for it
      if (reason !== "user") earlyClosed.set(sid, { reason, message });
      return;
    }
    set((s) => ({
      sessions: s.sessions.map((x) =>
        x.id === sid ? { ...x, connected: false, closedReason: reason, closedMessage: message } : x
      ),
    }));
    if (reason !== "user") get().showToast(closedText(sess.title, reason, message));
  },

  async listFiles(sid, path) {
    set((s) => ({
      files: {
        ...s.files,
        [sid]: { ...(s.files[sid] ?? { path: ".", entries: [] }), loading: true, error: null },
      },
    }));
    try {
      const r = await api.sftpList(sid, path);
      set((s) => ({
        files: { ...s.files, [sid]: { path: r.path, entries: r.entries, loading: false, error: null } },
      }));
      if (r.skipped > 0) {
        get().showToast(
          `${r.skipped} item${r.skipped === 1 ? "" : "s"} with names that are not valid UTF-8 ${r.skipped === 1 ? "is" : "are"} not shown`
        );
      }
    } catch (e) {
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
        transfers[idx] = {
          ...t,
          transferred: t.done && !t.error ? t.transferred : t.transferred || old.transferred,
          total: t.total || old.total,
          speed: t.done ? 0 : speed,
          updatedAt: now,
        };
      } else {
        transfers.push({ ...t, speed: 0, updatedAt: now });
      }
      return { transfers: transfers.slice(-50) };
    });
  },

  clearTransfers() {
    set((s) => ({ transfers: s.transfers.filter((t) => !t.done) }));
  },

  openDialog(d) {
    set({ dialog: d });
  },
  closeDialog() {
    set({ dialog: null });
  },

  showToast(msg) {
    if (toastTimer) window.clearTimeout(toastTimer);
    set({ toast: msg });
    toastTimer = window.setTimeout(() => set({ toast: null }), 4000);
  },

  setSplit(v) {
    set({ split: Math.min(80, Math.max(25, v)) });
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
    set({ view: v });
  },

  ingestStats(sid, stats) {
    const hostId = get().sessions.find((x) => x.id === sid)?.hostId;
    if (!hostId) return;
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
        [hostId]: { ...(s.monitor[hostId] ?? emptyMonitor()), error, running: false },
      },
    }));
  },

  setMonitorRunning(sid, running) {
    const hostId = get().sessions.find((x) => x.id === sid)?.hostId;
    if (!hostId) return;
    set((s) => ({
      monitor: {
        ...s.monitor,
        [hostId]: { ...(s.monitor[hostId] ?? emptyMonitor()), running },
      },
    }));
  },
}));
