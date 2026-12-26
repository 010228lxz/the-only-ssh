import * as api from "./api";
import { errorMessage } from "./errors";
import { useStore } from "./store";
import type { MonitorErrorPayload, MonitorStatsPayload } from "./types";

// The remote script normally emits a sample every two seconds. Allow for a
// busy SSH channel, including the initial delay before the first sample.
const STALE_MS = 15_000;
const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_MS = 60_000;

type Stream = {
  host: string;
  timeout?: number;
  delay: number;
  retrying: boolean;
};

// Only the current owner of a host's monitor may supply samples or restart
// collection. A tab switch does not change that owner.
export function monitorSessions() {
  const streams = new Map<string, Stream>();

  function fail(sid: string, error: string) {
    const stream = streams.get(sid);
    if (!stream || stream.retrying) return;
    clearTimeout(stream.timeout);
    stream.retrying = true;
    useStore.getState().setMonitorError(sid, `${error} Retrying in ${stream.delay / 1000}s.`);
    stream.timeout = window.setTimeout(() => start(sid, stream), stream.delay);
    stream.delay = Math.min(MAX_RETRY_MS, stream.delay * 2);
  }

  function watch(sid: string, stream: Stream) {
    clearTimeout(stream.timeout);
    stream.timeout = window.setTimeout(() => {
      // A silent stream may still exist on the worker. Stop it before
      // restarting, since starting an already-open channel is a no-op.
      void api.monitorStop(sid).catch(() => {});
      fail(sid, "No recent monitoring data.");
    }, STALE_MS);
  }

  function start(sid: string, stream: Stream) {
    if (streams.get(sid) !== stream) return;
    stream.retrying = false;
    useStore.getState().resetMonitor(stream.host, true);
    watch(sid, stream);
    const attempt = stream.timeout;
    void api.monitorStart(sid).catch(e => {
      if (streams.get(sid)?.timeout === attempt) fail(sid, errorMessage(e));
    });
  }

  function stop(sid: string, stream: Stream) {
    clearTimeout(stream.timeout);
    streams.delete(sid);
    void api.monitorStop(sid).catch(() => {});
    useStore.getState().resetMonitor(stream.host, false);
  }

  function reconcile() {
    const owners = new Map<string, string>();
    for (const s of useStore.getState().sessions) {
      if (s.connected && !s.local && !owners.has(s.hostId)) owners.set(s.hostId, s.id);
    }
    for (const [sid, stream] of streams) {
      if (owners.get(stream.host) !== sid) stop(sid, stream);
    }
    for (const [host, sid] of owners) {
      if (streams.has(sid)) continue;
      const stream = { host, delay: FIRST_RETRY_MS, retrying: false };
      streams.set(sid, stream);
      start(sid, stream);
    }
  }

  const unsubscribe = useStore.subscribe((state, prev) => {
    if (state.sessions !== prev.sessions) reconcile();
  });
  reconcile();
  return {
    stats({ session_id: sid, stats }: MonitorStatsPayload) {
      const stream = streams.get(sid);
      if (!stream || stream.retrying) return;
      stream.delay = FIRST_RETRY_MS;
      watch(sid, stream);
      useStore.getState().ingestStats(sid, stats);
    },
    error({ session_id, error }: MonitorErrorPayload) {
      fail(session_id, error);
    },
    dispose() {
      unsubscribe();
      for (const [sid, stream] of streams) stop(sid, stream);
    },
  };
}
