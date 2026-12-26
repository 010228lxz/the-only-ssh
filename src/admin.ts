import { invoke } from "@tauri-apps/api/core";

export type AdminTab = "Docker" | "Services";

// The SSH worker accepts one admin job per session. A log read may still be
// finishing when a different tab opens, or when a paused viewer resumes.
const pending = new Map<string, Promise<string>>();
export async function serverCommand(
  sid: string, tab: AdminTab, operation: string, id: string, active: () => boolean,
) {
  const job = Promise.resolve(pending.get(sid)).catch(() => {}).then(() => {
    if (!active()) throw new Error("Server tool closed");
    return invoke<string>("admin", { sessionId: sid, action: { scope: tab.toLowerCase(), operation, id } });
  });
  pending.set(sid, job);
  try {
    return await job;
  } finally {
    if (pending.get(sid) === job) pending.delete(sid);
  }
}
