import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { errorMessage } from "./errors";
import { sessionEndpoint, sessionRoute } from "./sessionSafety";
import { useStore } from "./store";
import type { Host } from "./types";

export type Forward = {
  mode: "local" | "remote" | "dynamic";
  port: number;
  host: string;
  target_port: number;
};
export type TunnelProfile = Forward & {
  id: string;
  name: string;
  hostId: string;
  route: string;
  auto: boolean;
};
type Tunnel = Forward & { id: string; clients: number; error?: string };
type Action = { kind: "list" } | { kind: "stop"; id: string } | ({ kind: "start" } & Forward);
type Channel = {
  hostId: string;
  route: string;
  rows: Tunnel[];
  pending?: Action;
  listError?: string;
  failures: Record<string, string>;
};
type Channels = Record<string, Channel>;

const key = "linuxssh.tunnelProfiles.v1";
const loopback = "127.0.0.1";

// Bind a profile to the login and every hop, including the actual addresses
// behind saved jump IDs. Never copy authentication fields into WebView storage.
function routeFor(hostId: string, hosts: Host[]) {
  const host = hosts.find(h => h.id === hostId);
  if (!host) return "";
  const endpoints: string[] = [];
  for (const id of sessionRoute(host)) {
    const hop = hosts.find(h => h.id === id);
    if (!hop) return "";
    endpoints.push(sessionEndpoint(hop));
  }
  return JSON.stringify(endpoints);
}

const port = (n: number) => Number.isInteger(n) && n > 0 && n <= 65535;
function valid(f: Forward) {
  if (!port(f.port)) return false;
  if (f.mode === "dynamic") return f.target_port === 0 && f.host === loopback;
  if (!port(f.target_port)) return false;
  if (f.mode === "remote") return f.host === loopback;
  return f.mode === "local" && typeof f.host === "string" && !!f.host &&
    !/[\s\x00-\x1f\x7f]/.test(f.host) && new TextEncoder().encode(f.host).length <= 255;
}

function load(): TunnelProfile[] {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(data)) return data.filter(p =>
      p && typeof p.id === "string" && !!p.id && typeof p.name === "string" && !!p.name.trim() &&
      typeof p.hostId === "string" && typeof p.route === "string" && !!p.route &&
      typeof p.auto === "boolean" && valid(p));
  } catch { /* Unreadable profiles must never open a listener. */ }
  return [];
}

export const useTunnels = create<{ profiles: TunnelProfile[]; channels: Channels }>(() =>
  ({ profiles: load(), channels: {} }));

function persist(profiles: TunnelProfile[], changed?: string) {
  try {
    localStorage.setItem(key, JSON.stringify(profiles));
  } catch { return "Could not save tunnel profiles. Check available storage."; }
  const channels = { ...useTunnels.getState().channels };
  for (const [sid, channel] of Object.entries(channels)) {
    if (!changed || !channel.failures[changed]) continue;
    const failures = { ...channel.failures };
    delete failures[changed];
    channels[sid] = { ...channel, failures };
  }
  useTunnels.setState({ profiles, channels });
  return "";
}

const sameListener = (a: Forward, b: Forward) =>
  a.port === b.port && (a.mode === "remote") === (b.mode === "remote");
const sameForward = (a: Forward, b: Forward) => sameListener(a, b) &&
  a.mode === b.mode && a.host.toLowerCase() === b.host.toLowerCase() && a.target_port === b.target_port;

export function saveProfile(sid: string, spec: Forward, name: string, auto: boolean, id?: string) {
  const { channels, profiles } = useTunnels.getState();
  const channel = channels[sid];
  if (!channel?.route) return "This connection’s saved route is unavailable.";
  if (!valid(spec)) return "Enter a valid host and ports from 1 to 65535.";
  name = name.trim();
  if (!name) return "Enter a profile name.";
  const { hostId, route } = channel;
  const others = profiles.filter(p => p.id !== id && p.hostId === hostId && p.route === route);
  if (others.some(p => p.name.toLowerCase() === name.toLowerCase())) return "This profile name is already in use.";
  if (others.some(p => sameForward(p, spec))) return "This tunnel is already saved.";
  if (auto && others.some(p => p.auto && sameListener(p, spec))) return "Another profile starts on this port at login.";
  const profile = { ...spec, hostId, route, name, auto, id: id ?? crypto.getRandomValues(new Uint32Array(4)).join("-") };
  return persist(id ? profiles.map(p => p.id === id ? profile : p) : [...profiles, profile], id);
}

export function deleteProfile(id: string) {
  return persist(useTunnels.getState().profiles.filter(p => p.id !== id), id);
}

// Local forwards and SOCKS proxies compete for the same local port even on
// different servers. Reserve the port before awaiting IPC, including for splits.
export function listenerOwner(channels: Channels, sid: string, spec: Forward) {
  const current = channels[sid];
  for (const [owner, channel] of Object.entries(channels)) {
    if (spec.mode === "remote" && current.route !== channel.route) continue;
    const pending = channel.pending;
    const starting = pending?.kind === "start" && sameListener(pending, spec);
    const occupied = starting ? pending : channel.rows.find(row => sameListener(row, spec));
    if (occupied) return { owner, starting, same: current.route === channel.route && sameForward(occupied, spec) };
  }
}

function update(sid: string, patch: Partial<Channel>) {
  useTunnels.setState(({ channels }) => ({ channels: { ...channels, [sid]: { ...channels[sid], ...patch } } }));
}

export async function tunnelAction(sid: string, action: Action, profile?: TunnelProfile) {
  const { channels, profiles } = useTunnels.getState();
  const current = channels[sid];
  if (!current) return;
  if (current.pending && (current.pending.kind !== "list" || action.kind === "list")) return;
  if (profile && (!profiles.includes(profile) || profile.route !== current.route || profile.hostId !== current.hostId)) return;
  const failures = { ...current.failures };
  if (profile) delete failures[profile.id];
  update(sid, { pending: action, failures });
  try {
    if (action.kind === "start") {
      if (!valid(action)) throw new Error("Enter a valid host and ports from 1 to 65535.");
      const held = listenerOwner(channels, sid, action);
      if (held) throw new Error(held.same ? "This tunnel is already running." : `Port ${action.port} is already in use.`);
    }
    const rows = await invoke<Tunnel[]>("tunnel", { sessionId: sid, action });
    // A list may return after a start or stop, or after this SSH session ends.
    if (useTunnels.getState().channels[sid]?.pending !== action) return;
    update(sid, { pending: undefined, rows, listError: undefined });
    return "";
  } catch (e) {
    if (useTunnels.getState().channels[sid]?.pending !== action) return;
    const message = errorMessage(e);
    const patch: Partial<Channel> = { pending: undefined };
    if (action.kind === "list") patch.listError = message;
    if (profile && useTunnels.getState().profiles.includes(profile)) {
      patch.failures = { ...useTunnels.getState().channels[sid].failures, [profile.id]: message };
    }
    update(sid, patch);
    return message;
  }
}

export function startProfile(sid: string, profile: TunnelProfile) {
  const { mode, port, host, target_port } = profile;
  return tunnelAction(sid, { kind: "start", mode, port, host, target_port }, profile);
}

async function restore(sid: string, channel: Channel) {
  const profiles = useTunnels.getState().profiles.filter(p => p.auto && p.hostId === channel.hostId);
  let started = 0;
  let failed = 0;
  for (const p of profiles) {
    const { channels } = useTunnels.getState();
    if (!channels[sid]) return;
    if (p.route !== channel.route) { failed++; continue; }
    if (listenerOwner(channels, sid, p)?.same) continue;
    const result = await startProfile(sid, p);
    if (result === "") started++;
    else if (result) failed++;
  }
  const state = useStore.getState();
  const session = state.sessions.find(s => s.id === sid && s.connected);
  if (!session || !(failed || started)) return;
  state.showToast(session.title + " · " + (failed
    ? `${failed} tunnel${failed > 1 ? "s" : ""} could not start. Check Server Tools → Tunnels.`
    : `Started ${started} tunnel${started > 1 ? "s" : ""}`));
}

export function watchTunnelProfiles() {
  function reconcile() {
    const { sessions, hosts } = useStore.getState();
    const live = sessions.filter(s => s.connected && !s.local);
    const previous = useTunnels.getState().channels;
    const channels: Channels = {};
    for (const s of live) {
      channels[s.id] = previous[s.id] ?? { hostId: s.hostId, route: routeFor(s.hostId, hosts), rows: [], failures: {} };
    }
    if (live.every(s => previous[s.id]) && live.length === Object.keys(previous).length) return;
    useTunnels.setState({ channels });
    for (const { id } of live) {
      // Defer until any immediate term:closed event has been applied.
      if (!previous[id]) queueMicrotask(() => void restore(id, channels[id]));
    }
  }
  reconcile();
  return useStore.subscribe((s, old) => { if (s.sessions !== old.sessions) reconcile(); });
}
