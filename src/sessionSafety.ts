import type { Host } from "./types";

/** A profile can be renamed without changing where its shells run. */
export function sessionEndpoint(host: Host) {
  return JSON.stringify([host.host.trim().toLowerCase(), host.port, host.username.trim(), host.jump_ids ?? []]);
}

export function sessionRoute(host: Host) {
  return [host.id, ...(host.jump_ids ?? [])];
}
