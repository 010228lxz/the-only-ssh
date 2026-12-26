import { create } from "zustand";
import { useLayoutEffect, useState } from "react";
import type { FileEntry, Host } from "./types";
import { sessionEndpoint } from "./sessionSafety";

// Capture this when a session opens. Changing a saved profile must never
// redirect that session's drafts to a different account or destination.
export function draftScope(host: Host, hosts: Host[]) {
  const route = [host.id, sessionEndpoint(host)];
  for (const id of host.jump_ids ?? []) {
    const hop = hosts.find(h => h.id === id);
    if (!hop) return "";
    route.push(sessionEndpoint(hop));
  }
  return JSON.stringify(route);
}

// Read the original address even when the connection was removed or edited.
export function draftAddress(scope: string) {
  try {
    const [, endpoint] = JSON.parse(scope);
    const [host, port, user] = JSON.parse(endpoint);
    if (typeof host === "string" && Number.isInteger(port) && typeof user === "string")
      return `${user}@${host.includes(":") ? "[" + host + "]" : host}:${port}`;
  } catch { /* A damaged label must not block recovery or deletion. */ }
  return "Unknown connection";
}

export interface LocalDraft {
  id: string;
  scope: string;
  file: FileEntry;
  revision: string;
  text: string;
  updatedAt: number;
}

// One key per editor, even for simultaneous edits to the same path. Do not
// include these in shared preferences, workspaces, or connection profiles.
const prefix = "linuxssh.localDraft.v1.";
function load() {
  const items: LocalDraft[] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      try {
        const item = JSON.parse(localStorage.getItem(key) ?? "null") as LocalDraft;
        if (item && typeof item.id === "string" && key === prefix + item.id &&
            typeof item.scope === "string" && typeof item.text === "string" &&
            typeof item.revision === "string" && item.revision && Number.isFinite(item.updatedAt) &&
            typeof item.file?.path === "string" && item.file.path.startsWith("/") &&
            item.file.name === item.file.path.split("/").pop() && item.file.name) items.push(item);
      } catch { /* One invalid entry must not hide other drafts. */ }
    }
  } catch { /* Storage may be unavailable. Writes surface the error to the editor. */ }
  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

export const useDrafts = create<{ items: LocalDraft[]; open: Record<string, string> }>(() => ({
  items: load(),
  open: {},
}));

function markOpen(id: string, sid?: string) {
  const open = { ...useDrafts.getState().open };
  if (sid) open[id] = sid;
  else delete open[id];
  useDrafts.setState({ open });
}

function storeDraft(item: LocalDraft) {
  // Commit to disk before showing a successful save. Quota errors leave the
  // previous copy intact and the editor open with the latest text.
  localStorage.setItem(prefix + item.id, JSON.stringify(item));
  useDrafts.setState(({ items }) => ({ items: [item, ...items.filter(d => d.id !== item.id)] }));
}

export function removeDraft(id: string) {
  localStorage.removeItem(prefix + id);
  useDrafts.setState(({ items }) => ({ items: items.filter(d => d.id !== id) }));
}

export function useDraftRecovery(sid: string, scope: string, file: FileEntry, recovery: LocalDraft | undefined,
  revision: string | undefined, text: string, changed: boolean) {
  const [id, setId] = useState(recovery?.id);
  const [failure, setFailure] = useState("");
  useLayoutEffect(() => {
    if (!id) return;
    markOpen(id, sid);
    return () => markOpen(id);
  }, [id, sid]);

  const clear = () => {
    if (!id) return true;
    try {
      removeDraft(id);
      setFailure("");
      setId(undefined);
      return true;
    } catch {
      setFailure("Could not remove the draft from this device.");
      return false;
    }
  };

  useLayoutEffect(() => {
    if (!id || !revision) return;
    if (!changed) {
      clear();
      return;
    }
    try {
      storeDraft({ id, scope, file, revision, text, updatedAt: Date.now() });
      setFailure("");
    } catch {
      setFailure("Could not save the latest edits locally. Copy them before closing.");
    }
  }, [id, revision, text, file, scope, changed]);

  return { enabled: !!id, failure, enable: () => setId(crypto.getRandomValues(new Uint32Array(4)).join("-")), clear };
}
