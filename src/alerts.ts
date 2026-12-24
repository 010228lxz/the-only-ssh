import { create } from "zustand";
import type { MonitorStats } from "./types";

export const metrics = ["CPU", "Memory", "Disk"] as const;
export type Metric = (typeof metrics)[number];
type Limits = Partial<Record<Metric, number>>;
type Alert = { host: string; message: string; at: number };
const key = "linuxssh.alerts";
function load(): Record<string, Limits> {
  try {
    const obj = JSON.parse(localStorage.getItem(key) || "{}");
    return typeof obj === "object" && obj && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}
export function readings(stats?: MonitorStats | null) {
  const percent = (used: number, total: number) => (total ? (100 * used) / total : undefined);
  return {
    CPU: stats?.cpu,
    Memory: stats && percent(stats.mem_used, stats.mem_total),
    Disk: stats && percent(stats.disk_used, stats.disk_total),
  };
}
const active = new Set<string>();
const last = new Map<string, number>();
export const useAlerts = create<{
  limits: Record<string, Limits>;
  history: Alert[];
  save: (host: string, limits: Limits) => void;
  check: (host: string, stats: MonitorStats) => string;
}>((set, get) => ({
  limits: load(),
  history: [],
  save(host, values) {
    const limits = { ...get().limits, [host]: values };
    localStorage.setItem(key, JSON.stringify(limits));
    metrics.forEach((m) => {
      active.delete(host + m);
      last.delete(host + m);
    });
    set({ limits });
  },
  check(host, stats) {
    const values = readings(stats);
    const messages: string[] = [];
    const at = Date.now();
    for (const metric of metrics) {
      const limit = get().limits[host]?.[metric];
      const value = values[metric];
      if (!limit || limit < 1 || limit > 100 || value == null) continue;
      const id = host + metric;
      if (value < limit) {
        active.delete(id);
        continue;
      }
      if (active.has(id) || at - (last.get(id) ?? 0) < 60000) continue;
      active.add(id);
      last.set(id, at);
      messages.push(`${metric} ${value.toFixed(0)}% (limit ${limit}%)`);
    }
    const message = messages.join(" · ");
    if (message) set((s) => ({ history: [{ message, host, at }, ...s.history].slice(0, 100) }));
    return message;
  },
}));
