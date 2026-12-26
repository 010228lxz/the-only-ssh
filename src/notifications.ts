import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useAlerts } from "./alerts";
import { useStore } from "./store";

type Choices = { threshold: boolean; disconnect: boolean };
export const noNotifications: Choices = { threshold: false, disconnect: false };
const key = "linuxssh.desktopNotifications.v1";
function read() {
  const hosts: Record<string, Choices> = {};
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    for (const [id, flags] of Object.entries(saved) as [string, Choices][]) {
      if (flags?.threshold === true || flags?.disconnect === true) {
        hosts[id] = { threshold: flags.threshold === true, disconnect: flags.disconnect === true };
      }
    }
  } catch { /* Default to off when preferences cannot be read. */ }
  return hosts;
}
export const useNotifications = create(() => ({ hosts: read() }));

async function requestPermission() {
  if (await invoke<string>("plugin:notification|request_permission") !== "granted") {
    throw new Error("Allow notifications for The Only SSH in system settings, then try again.");
  }
}

export async function setNotifications(host: string, flags: Choices) {
  const was = useNotifications.getState().hosts[host] ?? noNotifications;
  if ((flags.threshold && !was.threshold) || (flags.disconnect && !was.disconnect)) await requestPermission();
  // Other hosts may have changed while waiting for a system prompt.
  const hosts = { ...useNotifications.getState().hosts };
  if (flags.threshold || flags.disconnect) hosts[host] = flags;
  else delete hosts[host];
  localStorage.setItem(key, JSON.stringify(hosts));
  useNotifications.setState({ hosts });
}

function send(title: string, body: string) {
  return invoke<void>("plugin:notification|notify", { options: { title, body } });
}

export async function testNotification() {
  await requestPermission();
  await send("The Only SSH", "This is a test desktop notification.");
}

// Only the main window subscribes. Never include a remote error, terminal
// output, credentials or command text in a lock-screen notification.
export function watchNotifications() {
  const lastLoss = new Map<string, number>();
  function deliver(host: string, kind: keyof Choices, body: string) {
    if (!useNotifications.getState().hosts[host]?.[kind]) return;
    const profile = useStore.getState().hosts.find(h => h.id === host);
    if (!profile) return;
    void send(profile.name, body).catch(() => {
      useStore.getState().showToast("Desktop notification failed. Check your system notification settings.");
    });
  }
  const stopAlerts = useAlerts.subscribe((current, previous) => {
    const alert = current.history[0];
    if (alert && alert !== previous.history[0]) deliver(alert.host, "threshold", alert.message);
  });
  const stopSessions = useStore.subscribe((state, previous) => {
    if (state.sessions === previous.sessions) return;
    for (const s of state.sessions) {
      if (s.local || s.connected || !["connection_lost", "internal_error"].includes(s.closedReason ?? "")) continue;
      if (!previous.sessions.some(old => old.id === s.id && old.connected)) continue;
      // A network drop can close many tabs on the same server at once.
      const at = Date.now();
      if (at - (lastLoss.get(s.hostId) ?? -Infinity) < 15_000) continue;
      lastLoss.set(s.hostId, at);
      deliver(s.hostId, "disconnect", "SSH connection lost.");
    }
  });
  return () => { stopAlerts(); stopSessions(); };
}
