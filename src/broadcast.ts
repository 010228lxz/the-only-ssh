import { create } from "zustand";
import { termWrite } from "./api";
import { away, useDetached } from "./floating";
import { useStore } from "./store";
import { terminals } from "./util";

type Group = { ids: string[]; live: boolean; approved: string[] };
export const useBroadcast = create<Group>(() => ({ ids: [], live: false, approved: [] }));

function productionIds(ids: string[]) {
  const { sessions, hosts } = useStore.getState();
  return ids.filter(id => {
    const s = sessions.find(s => s.id === id);
    return (s?.temporary ?? hosts.find(h => h.id === s?.hostId))?.production;
  });
}

function valid(ids: string[]) {
  const { sessions, activeId, view } = useStore.getState();
  return ids.length >= 2 && view === "terminal" && activeId && ids.includes(activeId) &&
    ids.every(id => !away(id) && sessions.some(s => s.id === id && s.connected && !s.local));
}

export function stopBroadcast(forget = false) {
  useBroadcast.setState(s => ({ live: false, approved: [], ids: forget || s.approved.length ? [] : s.ids }));
}

// A new session, even on the same host, must never join implicitly.
function checkGroup() {
  const { ids, live, approved } = useBroadcast.getState();
  if (ids.length && (!valid(ids) || productionIds(ids).some(id => !approved.includes(id)))) {
    stopBroadcast(true);
    if (live) useStore.getState().showToast("Broadcast stopped. The selected terminals changed.");
  }
}
useStore.subscribe(checkGroup);
useDetached.subscribe(checkGroup);

export function loseBroadcastFocus() {
  const { ids, live } = useBroadcast.getState();
  if (ids.length) stopBroadcast(true);
  if (live) useStore.getState().showToast("Broadcast stopped when the window lost focus. Review targets to restart.");
}
window.addEventListener("blur", loseBroadcastFocus);
document.addEventListener("visibilitychange", () => { if (document.hidden) loseBroadcastFocus(); });

export function startBroadcast(ids: string[], reviewed: string[] = []) {
  const approved = productionIds(ids);
  if (!valid(ids) || approved.some(id => !reviewed.includes(id))) return;
  useBroadcast.setState({ ids, live: true, approved });
  useStore.getState().openTool(null);
}

export function toggleBroadcast() {
  const { ids, live } = useBroadcast.getState();
  if (live) return stopBroadcast();
  if (valid(ids)) return startBroadcast(ids);
  const state = useStore.getState();
  const available = state.sessions.filter(s => s.connected && !s.local && !away(s.id));
  if (available.length < 2 || !available.some(s => s.id === state.activeId)) {
    return state.showToast("Focus an SSH terminal and connect at least two SSH sessions in this window.");
  }
  state.openTool({ kind: "broadcast", live: true });
}

export function writeInput(id: string, data: string, userKey: boolean) {
  const group = useBroadcast.getState();
  const fanOut = userKey && group.live && useStore.getState().activeId === id && valid(group.ids);
  const targets = fanOut ? group.ids : [id];
  void Promise.all(targets.map(target => termWrite(target, data))).catch(() => {
    if (group.live && group === useBroadcast.getState()) stopBroadcast(true);
    useStore.getState().showToast(fanOut
      ? "Broadcast stopped. Input failed on at least one terminal. Check every shell before retrying."
      : "Terminal input could not be queued. Check the connection and input buffer.");
  });
}

// Let each terminal apply its own bracketed-paste setting.
export function pasteInput(id: string, text: string) {
  const { live, ids } = useBroadcast.getState();
  if (live && valid(ids) && useStore.getState().activeId === id) {
    if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text)) {
      return useStore.getState().showToast("Stop broadcast before pasting multiple lines or escape sequences.");
    }
    for (const target of ids) terminals.get(target)?.term.paste(text);
  } else terminals.get(id)?.term.paste(text);
}
