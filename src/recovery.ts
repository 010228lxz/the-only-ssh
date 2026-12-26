import { create } from "zustand";
import { capture, validWorkspace, type Workspace } from "./layout";
import { sessionEndpoint, sessionRoute } from "./sessionSafety";
import { useStore } from "./store";
import { terminals } from "./util";
import type { Host } from "./types";

type State = ReturnType<typeof useStore.getState>;
type Snapshot = Workspace & { endpoints: [string, string][] };
const key = "linuxssh.lastSession.v1";
const preference = "linuxssh.rememberLayout";

function load(): Snapshot | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null") as Snapshot;
    if (saved?.id === "previous" && validWorkspace(saved) &&
        Array.isArray(saved.endpoints) && saved.endpoints.every(pair =>
          Array.isArray(pair) && pair.length === 2 && pair.every(value => typeof value === "string"))) return saved;
  } catch { /* Corrupt or unavailable storage must not prevent startup. */ }
  return null;
}

const enabled = localStorage.getItem(preference) !== "0";
export const useRecovery = create<{ enabled: boolean; previous: Snapshot | null }>(() =>
  ({ enabled, previous: enabled ? load() : null }));

// Include jump destinations. Changing a gateway behind an unchanged profile
// also requires a fresh manual connection.
function endpoints(ids: string[], hosts: Host[]) {
  const result = new Map<string, string>();
  for (const id of ids) {
    if (id === "@local") continue;
    const host = hosts.find(h => h.id === id);
    if (!host) return null;
    for (const hop of sessionRoute(host)) {
      const target = hosts.find(h => h.id === hop);
      if (!target) return null;
      result.set(hop, sessionEndpoint(target));
    }
  }
  return Array.from(result);
}

export function available(snapshot: Snapshot, hosts: Host[]) {
  const current = endpoints(snapshot.panes.map(p => p.hostId), hosts);
  return current !== null && JSON.stringify(current) === JSON.stringify(snapshot.endpoints);
}

export function describeSession(state: State) {
  return {
    ...capture(state.tabs, state.activeId!, sid => {
      const session = state.sessions.find(s => s.id === sid)!;
      return {
        hostId: session.hostId, path: state.files[sid]?.path ?? ".",
        mode: session.fileMode, follow: session.follow, fileSplit: session.fileSplit,
        cwd: terminals.get(sid)?.cwd ?? session.restoreCwd,
      };
    }),
    fileSplit: state.split, sidebar: state.sidebar, fileFocus: state.view === "sftp",
  };
}

function warn() {
  useStore.getState().showToast("Could not save session recovery settings. Check available storage.");
}

export function forgetSession() {
  try {
    localStorage.removeItem(key);
    last = "";
    interrupted = false;
    useRecovery.setState({ previous: null });
  } catch { warn(); }
}

export function rememberLayout(enabled: boolean) {
  try {
    localStorage.setItem(preference, enabled ? "1" : "0");
    useRecovery.setState({ enabled });
    if (!enabled) forgetSession();
    else snapshot();
  } catch { warn(); }
}

let interrupted = false;
let last = "";
function snapshot() {
  const s = useStore.getState();
  if (!useRecovery.getState().enabled || !s.activeId || s.restoring || interrupted) return;
  const layout = describeSession(s);
  const routes = endpoints(layout.panes.map(p => p.hostId), s.hosts);
  if (!routes) return;
  const serialized = JSON.stringify({ ...layout, id: "previous", name: "Previous session", endpoints: routes });
  if (last === serialized) return;
  try {
    localStorage.setItem(key, serialized);
    last = serialized;
    if (useRecovery.getState().previous) useRecovery.setState({ previous: null });
  } catch { warn(); }
}

// The main window alone writes snapshots. Never save a partial restore over
// the complete layout, including when a password or host-key prompt is cancelled.
export function watchSession() {
  let beforeRestore = 0;
  const stop = useStore.subscribe((s, old) => {
    if (s.restoring && !old.restoring) beforeRestore = old.sessions.length;
    if (!useRecovery.getState().enabled || s.restoring) return;
    if (old.restoring) {
      interrupted = s.sessions.length < beforeRestore + old.restoring.workspace.panes.length;
    } else if (s.sessions.length > old.sessions.length) interrupted = false;
    if (!s.activeId) {
      if (old.activeId) {
        if (interrupted) useRecovery.setState({ previous: load() });
        else forgetSession();
      }
      last = "";
      return;
    }
    if (old.restoring || old.sessions !== s.sessions || old.activeId !== s.activeId ||
        old.tabs !== s.tabs || old.files !== s.files || old.sidebar !== s.sidebar || old.view !== s.view) snapshot();
  });
  window.addEventListener("pagehide", snapshot);
  window.addEventListener("terminal-directory", snapshot);
  return () => {
    stop();
    window.removeEventListener("pagehide", snapshot);
    window.removeEventListener("terminal-directory", snapshot);
  };
}
