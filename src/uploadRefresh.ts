import { useStore } from "./store";
import { parentDir } from "./util";

// Coalesce bursts of completions, including uploads queued by drag-and-drop.
// If navigation is in flight, check the destination after that request settles.
export function uploadRefreshQueue() {
  const pending = new Map<string, Set<string>>();
  const refreshing = new Set<string>();
  let timer: number | undefined;
  function schedule() {
    timer ??= window.setTimeout(() => {
      timer = undefined;
      for (const [sid, folders] of pending) {
        const state = useStore.getState();
        const listing = state.files[sid];
        const connected = state.sessions.some(s => s.id === sid && s.connected);
        if (connected && (listing?.loading || refreshing.has(sid))) continue;
        pending.delete(sid);
        if (connected) window.dispatchEvent(new CustomEvent("sftp-uploaded", { detail: { sid, folders } }));
        if (connected && listing && folders.has(listing.path)) {
          refreshing.add(sid);
          void state.listFiles(sid, listing.path, "refresh").finally(() => {
            refreshing.delete(sid);
            if (pending.has(sid)) schedule();
          });
        }
      }
    }, 120);
  }
  const unsubscribe = useStore.subscribe((state, prev) => {
    if (pending.size && (state.files !== prev.files || state.sessions !== prev.sessions)) schedule();
  });
  return {
    add(sid: string, remote: string) {
      if (!pending.has(sid)) pending.set(sid, new Set());
      pending.get(sid)!.add(parentDir(remote));
      schedule();
    },
    dispose() {
      unsubscribe();
      clearTimeout(timer);
      pending.clear();
    },
  };
}
