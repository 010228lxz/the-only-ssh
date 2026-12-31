import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useStore } from "./store";
import { joinRemote } from "./util";
import * as api from "./api";
import type { FileEntry } from "./types";

export type MoveAction =
  | { kind: "check"; path: string; size: number; mtime: number; offset: number }
  | { kind: "remove_moved"; path: string; size: number; mtime: number; directory: boolean };
type Remote = MoveAction | {kind:"accounts"} | { path: string } & (
  | { kind: "read"; tail?: boolean }
  | { kind: "save"; revision: string; content: string }
  | { kind: "move"; to: string }
  | { kind: "attributes"; mode: number; uid?: number; gid?: number; expected:[number,number,number] }
);
export type Stage = { id: string; paths: string[] };
export type ReadResult = { binary?: boolean; warning?:string; content?: string; image?: string; revision?: string; truncated?: boolean };
export const fileAction = <T = void>(sessionId: string, action: Remote) =>
  invoke<T>("file_action", { sessionId, action });
export const localFiles = <T = void>(
  action:
    | { kind: "prepare"; names: string[] }
    | { kind: "release" | "extract" | "zip" | "tar"; id: string }
    | { kind:"archive";id:string;action:{op:"browse";local?:string}|{op:"preview";entry:string}|{op:"export";entries:string[];local?:string}}
    | { kind: "launch"; id: string; editor: string; extension: string; content: string }
    | { kind: "poll"; id: string; extension: string }
    | { kind: "compare"; dir: string },
) => invoke<T>("local_files", { action });

export const validName = (s: string) => !!s && s !== "." && s !== ".." && !/[/\x00-\x1f\x7f]/.test(s);
export type Selection = { sid: string; entries: FileEntry[] };
type Library = {
  clipboard?: Selection;
  tree?: { owner: string; sid: string; path: string; hidden: boolean; go: (path: string) => void };
  editDefault: boolean;
  setEditDefault: (editDefault: boolean) => void;
  favorites: Record<string, string[]>;
  toggle: (hostId: string, path: string) => void;
};
function saved(): Record<string, string[]> {
  try {
    const raw: Record<string, string[]> = JSON.parse(localStorage.getItem("linuxssh.favorites") ?? "{}");
    return Object.fromEntries(
      Object.entries(raw).filter(([, v]) => Array.isArray(v) && v.every((p) => typeof p === "string")),
    );
  } catch {
    return {};
  }
}
export const useFileLibrary = create<Library>((set, get) => ({
  favorites: saved(),
  editDefault: localStorage.getItem("linuxssh.editDefault") === "1",
  setEditDefault(editDefault) {
    localStorage.setItem("linuxssh.editDefault", editDefault ? "1" : "0");
    set({ editDefault });
  },
  toggle(hostId, path) {
    const current = get().favorites[hostId] ?? [];
    const favorites = {
      ...get().favorites,
      [hostId]: current.includes(path) ? current.filter((p) => p !== path) : [...current, path],
    };
    localStorage.setItem("linuxssh.favorites", JSON.stringify(favorites));
    set({ favorites });
  },
}));

// The worker can finish a small transfer before the task id arrives via IPC.
export async function finish(task: Promise<string>, allowSkips = false) {
  const id = await task;
  await new Promise<void>((resolve, reject) => {
    const check = () => {
      const t = useStore.getState().transfers.find((t) => t.taskId === id);
      if (!t?.done) return;
      unsubscribe();
      if (t.error || (!allowSkips && t.skippedTotal)) reject(new Error(t.error || "Some files were skipped"));
      else resolve();
    };
    const unsubscribe = useStore.subscribe(check);
    check();
  });
}

export async function stageFiles(
  source: { sid: string; entries: Pick<FileEntry, "name" | "path" | "is_symlink" | "is_dir" | "size" | "mtime">[] },
  destination: string,
  folder: string,
  op: "copy" | "duplicate" | "zip" | "tar" | "extract",
  policy: "strict" | "overwrite" | "skip" = "strict",
) {
  const items = source.entries;
  if (!items.length || items.some((f) => f.is_symlink || !validName(f.name)))
    throw new Error("Select regular files or folders");
  const names = items.map((f) => f.name);
  const base = names.length === 1 ? names[0] : "Archive";
  const targets =
    op === "zip" || op==="tar"
      ? [base + "."+op]
      : op === "extract"
        ? [base.replace(/\.zip$/i, "") || "Extracted"]
        : names.map((name) => (op === "duplicate" ? name.replace(/(\.[^.]+)?$/, " copy$1") : name));
  if (!targets.every(validName)) throw new Error("Invalid destination");
  const paths = targets.map((name) => joinRemote(folder, name));
  if (policy === "strict" && (await api.sftpStat(destination, paths)).some(Boolean))
    throw new Error("An item with this name already exists in the destination");
  if (op==="copy" && source.sid!==destination && items.every(f=>!f.is_dir)) {
    for(const [i,file] of items.entries()){
      const {path,size,mtime}=file;
      await finish(invoke<string>("sftp_relay", {sourceId:source.sid,sessionId:destination,
        file:{path,size,mtime},remote:paths[i],policy}),policy==="skip");
    }
    return;
  }
  const { id, paths: local } = await localFiles<Stage>({ kind: "prepare", names });
  try {
    for (const [i, f] of items.entries()) {
      await finish(api.sftpDownload(source.sid, f.path, local[i], "strict"));
    }
    const output = op === "zip" || op==="tar" || op === "extract" ? [await localFiles<string>({ kind: op, id })] : local;
    for (const [i, path] of output.entries()) {
      await finish(api.sftpUpload(destination, path, paths[i], policy), policy === "skip");
    }
  } finally {
    await localFiles({ kind: "release", id });
  }
}

type Comparable = Pick<FileEntry, "name" | "is_symlink" | "is_dir" | "mtime" | "size">;
export async function compareDirectory(dir: string, remote: FileEntry[]) {
  const local = new Map((await localFiles<Comparable[]>({ kind: "compare", dir })).map((f) => [f.name, f]));
  const diff: [string, string][] = [];
  for (const f of remote) {
    const other = local.get(f.name);
    local.delete(f.name);
    if (!other) diff.push([f.name, "Remote only"]);
    else if (f.is_dir !== other.is_dir || f.is_symlink !== other.is_symlink) diff.push([f.name, "Different kind"]);
    else if (f.is_symlink) diff.push([f.name, "Link · unchecked"]);
    else if (!f.is_dir && f.size !== other.size) diff.push([f.name, "Different size"]);
    else if (!f.is_dir && f.mtime !== other.mtime)
      diff.push([f.name, f.mtime > other.mtime ? "Remote newer" : "Local newer"]);
  }
  for (const name of local.keys()) diff.push([name, "Local only"]);
  return diff;
}
