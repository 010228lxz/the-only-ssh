import * as api from "./api";
import { sessionEndpoint } from "./sessionSafety";
import { useStore } from "./store";
import type { ConflictPolicy, Transfer, TransferRoute } from "./types";

function destination(sid: string) {
  const { sessions, hosts } = useStore.getState();
  const session = sessions.find(s => s.id === sid && s.connected && !s.local);
  if (!session) return;
  const host = session.temporary ?? hosts.find(h => h.id === session.hostId);
  if (!host) return;
  const jumps = (host.jump_ids ?? []).map(id => hosts.find(h => h.id === id));
  if (jumps.some(h => !h)) return;
  return {
    sid, hostId: session.hostId, temporary: !!session.temporary,
    address: host.username + "@" + (host.host.includes(":") ? "[" + host.host + "]" : host.host) + ":" + host.port,
    signature: JSON.stringify([sessionEndpoint(host), ...jumps.map(h => sessionEndpoint(h!))]),
    production: !!host.production,
  };
}

export function retryTarget(route: TransferRoute) {
  const candidates = useStore.getState().sessions
    .filter(s => s.hostId === route.hostId && !!s.temporary === route.temporary)
    .map(s => destination(s.id))
    .filter(t => t && t.signature === route.signature);
  return candidates.find(t => t?.sid === route.sid) ??
    (!route.temporary && candidates.length === 1 ? candidates[0] : undefined);
}

// Progress can arrive either side of the command response. Keep paths in
// memory only, and only for operations that can safely be repeated alone.
const pending = new Map<string, TransferRoute>();
export function takeRoute(taskId: string) {
  const route = pending.get(taskId);
  pending.delete(taskId);
  return route;
}

export async function directTransfer(kind: Transfer["kind"], sid: string, local: string, remote: string, policy: ConflictPolicy) {
  const target = destination(sid);
  const id = await (kind === "upload" ? api.sftpUpload(sid, local, remote, policy)
    : api.sftpDownload(sid, remote, local, policy));
  if (!target) return;
  const route = { ...target, local, remote };
  const { transfers } = useStore.getState();
  if (transfers.some(t => t.taskId === id)) {
    useStore.setState({ transfers: transfers.map(t => t.taskId === id ? { ...t, route } : t) });
  } else {
    pending.set(id, route);
  }
}
