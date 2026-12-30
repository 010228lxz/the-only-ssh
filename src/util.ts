import type { SearchAddon } from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { Host, SessionInfo, SshConfigEntry } from "./types";

export const DEFAULT_GROUP = "Default";
/** Group name stored by releases that had a Chinese UI (written with escapes to keep the source ASCII). */
const LEGACY_DEFAULT_GROUP = "\u9ed8\u8ba4\u5206\u7ec4";

export function normalizeGroup(group: string | undefined | null): string {
  const g = (group ?? "").trim();
  return !g || g === LEGACY_DEFAULT_GROUP ? DEFAULT_GROUP : g;
}

export const isWindows = () => /Windows/i.test(navigator.userAgent);
export const isMac = () => /Macintosh|Mac OS X/.test(navigator.userAgent);

/** Adds a number suffix when several sessions of one host are open, so they do not look like duplicates. */
export function sessionTitle(list: SessionInfo[], s: SessionInfo): string {
  const same = list.filter((x) => x.hostId === s.hostId);
  return same.length > 1 ? `${s.title} · ${same.indexOf(s) + 1}` : s.title;
}

/** Session id → xterm instance. Terminal bytes bypass React state and are written directly. */
export const terminals = new Map<string, { term: Terminal; fit: FitAddon; search: SearchAddon; cwd?: string }>();

const MAX_PENDING_BYTES = 2 * 1024 * 1024;
const pending = new Map<string, { chunks: Uint8Array[]; size: number }>();

/**
 * Writes terminal output. Output can arrive before the terminal view for a new session has
 * been created (the first prompt / MOTD), so it is buffered until `attachTerminal` is called.
 */
export function writeTerm(sid: string, bytes: Uint8Array) {
  const t = terminals.get(sid);
  if (t) {
    t.term.write(bytes);
    return;
  }
  let p = pending.get(sid);
  if (!p) {
    p = { chunks: [], size: 0 };
    pending.set(sid, p);
  }
  p.chunks.push(bytes);
  p.size += bytes.length;
  while (p.size > MAX_PENDING_BYTES && p.chunks.length > 1) p.size -= p.chunks.shift()!.length;
}

export function attachTerminal(sid: string, term: Terminal, fit: FitAddon, search: SearchAddon) {
  terminals.set(sid, { term, fit, search });
  // The buffered start of the session is replayed but kept: React StrictMode (development) creates
  // the terminal twice and the second one needs the first prompt as well. It is dropped by
  // `discardPending` when the session goes away.
  const p = pending.get(sid);
  if (p) for (const chunk of p.chunks) term.write(chunk);
}

export function detachTerminal(sid: string) {
  terminals.delete(sid);
}

export function discardPending(sid: string) {
  pending.delete(sid);
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

export function fmtSize(n: number): string {
  if (n <= 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n < 1024 * 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  return `${(n / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`;
}

/** Compact size: no space, trailing zeros dropped, short units (53.80 GB → 53.8G); for single-line layouts in the narrow sidebar. */
export function fmtSizeShort(n: number): string {
  return fmtSize(n)
    .replace(" ", "")
    .replace(/(\.\d*?)0+([KMGT]?B)$/, "$1$2")
    .replace(/\.([KMGT]?B)$/, "$1")
    .replace(/([KMGT])B$/, "$1");
}

export function fmtTime(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

export function joinRemote(base: string, name: string): string {
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

export function parentDir(p: string): string {
  const idx = p.replace(/\/+$/, "").lastIndexOf("/");
  return idx <= 0 ? "/" : p.slice(0, idx);
}

export function fmtPerm(perm: number, isDir: boolean, isLink = false): string {
  if (perm == null) return "—";
  const bits = "rwxrwxrwx";
  let s = isLink ? "l" : isDir ? "d" : "-";
  for (let i = 0; i < 9; i++) {
    const enabled = !!(perm & (1 << (8-i)));
    const special = i === 2 ? perm & 0o4000 : i === 5 ? perm & 0o2000 : i === 8 ? perm & 0o1000 : 0;
    const letter = i === 8 ? "t" : "s";
    s += special ? enabled ? letter : letter.toUpperCase() : enabled ? bits[i] : "-";
  }
  return s;
}

/** Semantic version comparison: positive if a > b, 0 if equal, negative if a < b. */
export function cmpVer(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

const normKeyPath = (p: string | null | undefined) => {
  const v = (p ?? "").trim().replace(/\\/g, "/");
  return isWindows() ? v.toLowerCase() : v;
};

/** The pieces that make two saved hosts the same connection (mirrors `Host::identity` in Rust). */
export const hostIdentity = (h: { host: string; port: number; username: string; auth: string; agent_socket?: string | null; key_path?: string | null; jump_ids?: string[] }) =>
  [
    h.host.trim().toLowerCase(),
    h.port,
    h.username.trim(),
    (h.jump_ids ?? []).join(","),
    h.auth === "agent" ? `agent:${h.agent_socket?.trim() ?? ""}` : h.auth === "key" ? `key:${normKeyPath(h.key_path)}` : "password",
  ].join("|");

/** The host a `~/.ssh/config` entry would be imported as. */
export const hostFromConfig = (e: SshConfigEntry, group: string): Host => ({
  id: "",
  name: e.alias,
  group,
  host: e.host_name,
  port: e.port,
  username: e.user ?? "root",
  auth: e.identity_file ? "key" : "password",
  key_path: e.identity_file,
  save_password: true,
});
