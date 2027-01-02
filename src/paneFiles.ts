import { invoke } from "@tauri-apps/api/core";
import * as api from "./api";
import { fileAction, finish, stageFiles, validName, type ReadResult, type MoveAction } from "./fileTools";
import type { Ask } from "./components/ConflictDialog";
import type { FileEntry, RemoteStat } from "./types";
import { useStore } from "./store";
import { joinRemote, parentDir } from "./util";

export type Source = string | null; // null is the local filesystem, otherwise a session ID
export type Item = Pick<FileEntry, "path" | "name" | "size" | "mtime" | "is_symlink" | "is_dir"> &
  Partial<Pick<FileEntry, "uid" | "gid" | "perm">>;
export type Listing = { path: string; parent: string | null; entries: Item[]; skipped: number };
export type Location = { source: Source; path: string };
type Chunk = { digest: string; next: number };

type LocalAction =
  | MoveAction
  | ({ path: string } & (
      | { kind: "list" | "read" | "stat" | "mkdir" }
      | { kind: "save"; content: string; revision: string }
      | { kind: "rename"; name: string }
      | { kind: "chmod"; mode: number; expected: number }
    ));
function local<T>(action: LocalAction) {
  return invoke<T>("local_pane", { action });
}

export function provider(source: Source) {
  return {
    async list(path: string): Promise<Listing> {
      if (source === null) return local<Listing>({ kind: "list", path });
      const result = await api.sftpList(source, path);
      return { ...result, parent: result.path === "/" ? null : parentDir(result.path) };
    },
    async stat(path: string): Promise<RemoteStat | null> {
      if (source === null) return local({ kind: "stat", path });
      return (await api.sftpStat(source, [path]))[0];
    },
    read(path: string) {
      const a = { kind: "read", path } as const;
      return source === null ? local<ReadResult>(a) : fileAction<ReadResult>(source, a);
    },
    write(path: string, content: string, revision: string) {
      available(source, true);
      const a = { kind: "save", path, content, revision } as const;
      return source === null ? local<ReadResult>(a) : fileAction<ReadResult>(source, a);
    },
    mkdir(path: string) {
      return source === null ? local<void>({ kind: "mkdir", path }) : api.sftpMkdir(source, path);
    },
    async rename(item: Item, name: string) {
      available(source, true);
      if (!validName(name) || item.is_symlink) throw new Error("Invalid name or symbolic link");
      if (source === null) return local<void>({ kind: "rename", path: item.path, name });
      return fileAction(source, { kind: "move", path: item.path, to: joinRemote(parentDir(item.path), name) });
    },
    async chmod(item: Item, mode: number) {
      if (item.perm == null || item.is_symlink) throw new Error("Permissions unavailable");
      if (source === null) return local<void>({ kind: "chmod", path: item.path, mode, expected: item.perm });
      if (item.uid == null || item.gid == null) throw new Error("Owner unavailable");
      return fileAction(source, {
        kind: "attributes",
        path: item.path,
        mode,
        expected: [item.perm, item.uid, item.gid],
      });
    },
    async target(dir: string, name: string) {
      if (source === null) return api.localPathInfo(dir, name);
      const path = joinRemote(dir, name);
      const [stat] = await api.sftpStat(source, [path]);
      if (stat?.is_symlink) throw new Error("Cannot replace a symbolic link");
      return { path, exists: !!stat, is_dir: !!stat?.is_dir };
    },
    check(item: Item, offset: number) {
      const { path, size, mtime } = item;
      const action: MoveAction = { kind: "check", path, size, mtime, offset };
      return source === null ? local<Chunk>(action) : fileAction<Chunk>(source, action);
    },
    remove(item: Item) {
      const { path, size, mtime, is_dir: directory } = item;
      const action: MoveAction = { kind: "remove_moved", path, size, mtime, directory };
      return source === null ? local<void>(action) : fileAction(source, action);
    },
  };
}

export function label(source: Source) {
  if (source === null) return "Local";
  const { sessions, hosts } = useStore.getState();
  const session = sessions.find(s => s.id === source);
  if (!session) return "Disconnected";
  const production = (session.temporary ?? hosts.find(h => h.id === session.hostId))?.production;
  const duplicate = sessions.some(s => s.id !== source && s.connected && s.title === session.title);
  return (production ? "PROD · " : "") + session.title + (duplicate ? " · " + source.slice(0, 6) : "");
}

export function available(source: Source, move: boolean) {
  if (source === null) return;
  const session = useStore.getState().sessions.find((s) => s.id === source);
  if (!session?.connected) throw new Error("Session disconnected");
  if (move && session.editing) throw new Error("Close the editor before moving items");
}

function safe(item: Item) {
  if (item.is_symlink || !validName(item.name) || !Number.isSafeInteger(item.size))
    throw new Error("Select regular files or folders without symbolic links");
}

// Only use paths returned by each provider for its own filesystem. Never derive
// local deletion paths from a server listing. Include hidden children as well.
async function verify(from: Source, to: Source, items: Item[], target: string, signal: AbortSignal) {
  const src = provider(from),
    dst = provider(to);
  const verified: Item[] = [];
  const mismatch = () => new Error("Copy could not be verified. Source items were kept.");
  const root = await dst.list(target);
  if (root.path !== target) throw mismatch();
  const targets = new Map(root.entries.map((e) => [e.name, e]));
  const pending = items.map((item) => ({ item, copy: targets.get(item.name), depth: 0 }));
  while (pending.length) {
    signal.throwIfAborted();
    const { item, copy, depth } = pending.pop()!;
    available(from, true);
    available(to, true);
    safe(item);
    if (!copy || copy.is_symlink || copy.is_dir !== item.is_dir || depth > 64) throw mismatch();
    if (item.is_dir) {
      const [a, b] = await Promise.all([src.list(item.path), dst.list(copy.path)]);
      if (
        a.path !== item.path ||
        b.path !== copy.path ||
        a.skipped ||
        b.skipped ||
        a.entries.length !== b.entries.length
      )
        throw mismatch();
      const children = new Map(b.entries.map((e) => [e.name, e]));
      for (const child of a.entries)
        pending.push({ item: child, copy: children.get(child.name), depth: depth + 1 });
    } else {
      if (item.size !== copy.size) throw mismatch();
      let offset = 0;
      do {
        signal.throwIfAborted();
        const [a, b] = await Promise.all([src.check(item, offset), dst.check(copy, offset)]);
        if (
          !Number.isSafeInteger(a.next) ||
          !a.digest ||
          a.digest !== b.digest ||
          a.next !== b.next ||
          (item.size > 0 && a.next <= offset) ||
          a.next > item.size
        )
          throw mismatch();
        offset = a.next;
      } while (offset < item.size);
    }
    verified.push(item);
  }
  return verified.reverse();
}

export async function transferItems(
  from: Location,
  to: Location,
  items: Item[],
  move: boolean,
  ask: Ask,
  setPhase: (phase: string) => void,
  signal: AbortSignal,
) {
  const a = from.source,
    b = to.source;
  if (!items.length) return;
  if (a === null && b === null) throw new Error("Choose a server in one pane");
  if (a === b && from.path === to.path) throw new Error("Choose a different destination folder");
  available(a, move);
  available(b, move);
  const plans = [];
  for (const item of items) {
    safe(item);
    if (a === b && item.is_dir && (to.path === item.path || to.path.startsWith(item.path + "/")))
      throw new Error("Cannot transfer a folder into itself");
    signal.throwIfAborted();
    const target = await provider(b).target(to.path, item.name);
    if (target.exists && (move || target.is_dir !== item.is_dir))
      throw new Error("Choose a destination without an existing “" + item.name + "”");
    plans.push({ item, target });
  }
  const clashes = plans.filter((p) => p.target.exists);
  let policy: "overwrite" | "skip" | "strict" = "strict";
  if (clashes.length || move) {
    const choice = await ask({
      title: move ? "Move selected items?" : "Items already exist",
      message: move
        ? `Move from ${label(a)} · ${from.path} to ${label(b)} · ${to.path}? ` +
          (a === b
            ? "The server will rename these items."
            : "After verifying the copies, the originals will be permanently removed.")
        : `Matching files in ${label(b)} · ${to.path} will be overwritten or skipped. Folders are merged.`,
      names: (move ? plans : clashes).map((p) => p.item.name),
      destructive: true,
      allowSkip: !move,
      overwriteLabel: move ? "Move" : "Overwrite",
    });
    if (choice === "cancel") return;
    if (!move) policy = choice;
  }
  setPhase(move && a === b ? "Moving…" : "Copying…");
  for (const { item, target } of plans) {
    signal.throwIfAborted();
    available(a, move);
    available(b, move);
    const action = target.exists ? policy : "strict";
    if (action === "skip" && !item.is_dir) continue;
    if (a === b && a !== null && move) {
      await fileAction(a, { kind: "move", path: item.path, to: target.path });
    } else if (a !== null && b !== null) {
      // Only the SFTP provider can supply a remote selection.
      await stageFiles({ sid: a, entries: [item] }, b, to.path, "copy", action);
    } else if (b !== null) {
      await finish(api.sftpUpload(b, item.path, target.path, action), !move);
    } else if (a !== null) {
      await finish(api.sftpDownload(a, item.path, target.path, action), !move);
    }
  }
  if (move && a !== b) {
    setPhase("Verifying copies…");
    const sources = await verify(a, b, items, to.path, signal);
    signal.throwIfAborted();
    setPhase("Removing originals…");
    for (const item of sources) {
      signal.throwIfAborted();
      available(a, true);
      available(b, true);
      await provider(a).remove(item);
    }
  }
}
