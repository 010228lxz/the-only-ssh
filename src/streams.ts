import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { errorMessage } from "./errors";

export type Hit = { path: string; line?: number; text?: string };
type Search = {
  kind: "search";
  path: string;
  query: string;
  content: boolean;
  regex: boolean;
  sensitive: boolean;
  include: string;
  exclude: string;
};
type Tail = { kind: "tail"; path: string; sudo: boolean };
export type GitRead =
  | { op: "root" | "status" | "log" | "stash" | "remotes" }
  | { op: "diff"; file: string; staged: boolean }
  | { op: "commit"; hash: string };
type Job =
  | { kind: "run"; text: string }
  | ({ kind: "git"; path: string } & GitRead)
  | { kind: "install_key"; name: string; fingerprint: string };
export type Result = { status: number | null; stdout: string; stderr: string; truncated: boolean };
type Packet<Row> = {
  result?: Result;
  sessionId: string;
  id: string;
  rows?: Row[];
  done?: boolean;
  error?: string;
  limited?: boolean;
  warning?: string;
};

// Register first. Even a search that finishes before the start reply must
// deliver all rows. A disposed view must not leave a remote channel open.
export function stream<A extends Search | Tail | Job>(
  sessionId: string,
  action: A,
  receive: (packet: Packet<A extends Tail ? { text: string } : Hit>) => void,
) {
  const id = crypto.randomUUID();
  let off: UnlistenFn | undefined;
  let disposed = false,
    done = false,
    started = false;
  const cancel = () => void invoke("stop_stream", { sessionId, id }).catch(() => {});
  void (async () => {
    try {
      off = await listen<Parameters<typeof receive>[0]>("exec:stream", ({ payload }) => {
        if (disposed || done || payload.id !== id || payload.sessionId !== sessionId) return;
        if (payload.done) {
          done = true;
          off?.();
        }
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

// Closing a sheet or changing the inspected folder retires outstanding channels.
export function collect(sessionId: string, action: Job, signal: AbortSignal): Promise<Result> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Cancelled"));
    const cancel = stream(sessionId, action, (packet) => {
      if (!packet.done) return;
      signal.removeEventListener("abort", abort);
      if (packet.error || !packet.result) reject(new Error(packet.error || "No result received"));
      else resolve(packet.result);
    });
    function abort() {
      cancel();
      reject(new Error("Cancelled"));
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}
