import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { errorMessage } from "./errors";

export type Hit = { path: string; line?: number; text?: string };
type Search = {
  kind: "search"; path: string; query: string; content: boolean;
  regex: boolean; sensitive: boolean; include: string; exclude: string;
};
type Tail = { kind: "tail"; path: string; sudo: boolean };
type Packet<Row> = {
  sessionId: string; id: string; rows?: Row[];
  done?: boolean; error?: string; limited?: boolean; warning?: string;
};

// Register first. Even a search that finishes before the start reply must
// deliver all rows. A disposed view must not leave a remote channel open.
export function stream<A extends Search | Tail>(
  sessionId: string, action: A,
  receive: (packet: Packet<A extends Tail ? { text: string } : Hit>) => void,
) {
  const id = crypto.randomUUID();
  let off: UnlistenFn | undefined;
  let disposed = false, done = false, started = false;
  const cancel = () => void invoke("stop_stream", { sessionId, id }).catch(() => {});
  void (async () => {
    try {
      off = await listen<Parameters<typeof receive>[0]>("exec:stream", ({ payload }) => {
        if (disposed || done || payload.id !== id || payload.sessionId !== sessionId) return;
        if (payload.done) { done = true; off?.(); }
        receive(payload);
      });
      if (disposed) return off();
      await invoke("exec_stream", { sessionId, id, action });
      started = true;
      if (disposed && !done) cancel();
    } catch (e) {
      if (!disposed && !done) {
        done = true;
        off?.();
        receive({ id, sessionId, done: true, error: errorMessage(e) });
      }
    }
  })();
  return () => {
    if (disposed || done) return;
    disposed = true;
    off?.();
    if (started) cancel();
  };
}
