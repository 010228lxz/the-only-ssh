import { available, label, provider, type Item, type Location, type Source } from "./paneFiles";
import { validName, finish, stageFiles } from "./fileTools";
import * as api from "./api";

export type Side = 0 | 1;
export type Pair<T> = [T, T];
export type End = { source: Source; item: Item };
export type Row = {
  name: string;
  items: Pair<Item | undefined>;
  status: "Same" | "Different" | "Left only" | "Right only" | "Type mismatch" | "Link skipped" | "Folder";
};
export type Change = "right" | "left" | "deleteLeft" | "deleteRight";
export type Plan = { row: Row; action: Change; stamps: Pair<string | undefined> };
export const destination = (action: Change): Side => (action === "left" || action === "deleteLeft" ? 0 : 1);
export const deleting = (action: Change) => action.startsWith("delete");
export const location = (p: Location) => label(p.source) + " · " + p.path;

export async function fingerprint({ item, source }: End, signal: AbortSignal) {
  const fs = provider(source);
  const parts: string[] = [];
  let offset = 0;
  do {
    signal.throwIfAborted();
    const { digest, next } = await fs.check(item, offset);
    if (!digest || !Number.isSafeInteger(next) || next > item.size || (item.size > 0 && next <= offset))
      throw new Error("Cannot verify " + item.name);
    parts.push(digest);
    offset = next;
  } while (offset < item.size);
  return parts.join(".");
}

// Glob matching with a single backtracking point. Never compile user input as regex.
function matches(pattern: string, name: string) {
  let i = 0,
    j = 0,
    star = -1,
    start = 0;
  while (j < name.length) {
    if (pattern[i] === "*") {
      star = i++;
      start = j;
    } else if (pattern[i] === "?" || pattern[i] === name[j]) {
      i++;
      j++;
    } else if (star !== -1) {
      i = star + 1;
      j = ++start;
    } else return false;
  }
  while (pattern[i] === "*") i++;
  return i === pattern.length;
}

type ScanOptions = { contents: boolean; ignore: string; links: boolean };
export async function scan(
  roots: Pair<Location>,
  options: ScanOptions,
  signal: AbortSignal,
  progress: (path: string) => void,
) {
  const ignored = options.ignore
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const rows: Row[] = [];
  const read = async (side: Side, path?: string) => {
    const items = new Map<string, Item>();
    if (!path) return items;
    const result = await provider(roots[side].source).list(path);
    if (result.skipped || result.path !== path) throw new Error("Incomplete or redirected folder · " + path);
    for (const f of result.entries) {
      if (!validName(f.name) || items.has(f.name) || !Number.isSafeInteger(f.size) || f.size < 0)
        throw new Error("Invalid entry in " + path);
      items.set(f.name, f);
    }
    return items;
  };
  async function walk(prefix: string, paths: Pair<string | undefined>, depth: number) {
    signal.throwIfAborted();
    if (depth > 64) throw new Error("Comparison exceeds 64 folder levels");
    progress(prefix || "Scanning folders…");
    const [a, b] = await Promise.all([read(0, paths[0]), read(1, paths[1])]);
    for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
      signal.throwIfAborted();
      const name = prefix + key;
      if (ignored.some((p) => matches(p, key) || matches(p, name))) continue;
      if (rows.length >= 10000)
        throw new Error("Comparison exceeds 10,000 paths. Choose a smaller folder or add exclusions.");
      const l = a.get(key),
        r = b.get(key);
      const items: Row["items"] = [l, r];
      let status: Row["status"];
      if (l?.is_symlink || r?.is_symlink) {
        if (!options.links) continue;
        status = "Link skipped";
      } else if (!l || !r) status = l ? "Left only" : "Right only";
      else if (l.is_dir !== r.is_dir) status = "Type mismatch";
      else if (l.is_dir) status = "Folder";
      else if (l.size !== r.size) status = "Different";
      else if (options.contents) {
        progress(name);
        const [x, y] = await Promise.all(
          items.map((item, i) => fingerprint({ source: roots[i].source, item: item! }, signal)),
        );
        status = x === y ? "Same" : "Different";
      } else status = l.mtime === r.mtime ? "Same" : "Different";
      rows.push({ name, items, status });
      if ((l?.is_dir || r?.is_dir) && status !== "Link skipped" && status !== "Type mismatch")
        await walk(name + "/", [l?.path, r?.path], depth + 1);
    }
  }
  await walk("", [roots[0].path, roots[1].path], 0);
  return rows;
}
export function allowed(row: Row, action: Change) {
  if (["Same", "Folder", "Link skipped", "Type mismatch"].includes(row.status)) return false;
  const dest = destination(action);
  return !!row.items[deleting(action) ? dest : 1 - dest];
}
const parent = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf("/")));
export function steps(rows: Row[], actions: Map<string, Change>) {
  const selected = new Map(actions);
  const byName = new Map(rows.map((row) => [row.name, row]));
  for (const [name, action] of actions) {
    const row = byName.get(name);
    if (!row || !allowed(row, action)) throw new Error("Invalid selection. Scan again.");
    for (let p = parent(name); p; p = parent(p)) {
      const ancestor = byName.get(p);
      if (!ancestor) throw new Error("Missing parent folder");
      if (ancestor.status === "Folder") continue;
      const other = selected.get(p);
      if (other && other !== action) throw new Error("Conflicting actions in " + p);
      if (!deleting(action)) selected.set(p, action);
    }
  }
  // Create parents before children. Only remove explicitly selected empty folders.
  const chosen = rows.filter((r) => selected.has(r.name)).map((row) => ({ row, action: selected.get(row.name)! }));
  return [...chosen.filter((c) => !deleting(c.action)), ...chosen.filter((c) => deleting(c.action)).reverse()];
}

function guard(roots: Pair<Location>) {
  const [a, b] = roots;
  if (a.source === null && b.source === null) throw new Error("Choose a server in one pane");
  if (
    a.source === b.source &&
    [a, b].some((dir, i) => (roots[1 - i].path + "/").startsWith(dir.path.replace(/\/$/, "") + "/"))
  )
    throw new Error("Choose separate folders that do not contain each other.");
  for (const r of roots) available(r.source, true);
}

async function validate(root: Location, item: Item | undefined, signal: AbortSignal) {
  if (!item) return;
  const fs = provider(root.source);
  const live = await fs.stat(item.path);
  if (
    !live ||
    live.is_symlink ||
    live.is_dir !== item.is_dir ||
    (!item.is_dir && (item.size !== live.size || item.mtime !== live.mtime))
  )
    throw new Error("Item changed. Scan again · " + item.path);
  return item.is_dir ? "directory" : fingerprint({ source: root.source, item }, signal);
}
export async function prepare(
  roots: Pair<Location>,
  rows: Row[],
  actions: Map<string, Change>,
  signal: AbortSignal,
  progress: (s: string) => void,
) {
  guard(roots);
  const plan: Plan[] = [];
  const all = steps(rows, actions);
  for (const step of all) {
    signal.throwIfAborted();
    const { row } = step;
    progress(row.name);
    const d = destination(step.action),
      item = row.items[d];
    if (deleting(step.action) && item?.is_dir) {
      const dir = await provider(roots[d].source).list(item.path);
      if (
        dir.path !== item.path ||
        dir.skipped ||
        dir.entries.some((f) => actions.get(row.name + "/" + f.name) !== step.action)
      )
        throw new Error("Cannot delete a folder containing skipped or unselected items · " + row.name);
    }
    const stamps = await Promise.all([
      validate(roots[0], row.items[0], signal),
      validate(roots[1], row.items[1], signal),
    ]);
    plan.push({ ...step, stamps });
  }
  return plan;
}

export async function apply(
  roots: Pair<Location>,
  rows: Row[],
  plan: Plan[],
  signal: AbortSignal,
  progress: (s: string) => void,
) {
  const dirs = roots.map((root) => new Map([["", root.path]]));
  for (const row of rows)
    row.items.forEach((item, i) => {
      if (item?.is_dir) dirs[i].set(row.name, item.path);
    });
  async function check(step: Plan) {
    guard(roots);
    const { row, stamps } = step;
    for (const side of [0, 1] as const) {
      signal.throwIfAborted();
      if ((await validate(roots[side], row.items[side], signal)) !== stamps[side])
        throw new Error("Contents changed. Review again · " + row.name);
    }
  }
  // Validate the whole plan before the first mutation. Check again at each step.
  for (const step of plan) {
    progress("Checking " + step.row.name);
    await check(step);
  }
  for (const [index, step] of plan.entries()) {
    const { row, action } = step;
    const d = destination(action),
      dest = roots[d].source,
      src = roots[1 - d].source;
    const fs = provider(dest);
    progress(index + 1 + " / " + plan.length + " · " + row.name);
    await check(step);
    signal.throwIfAborted();
    const existing = row.items[d];
    if (deleting(action)) {
      await fs.remove(existing!);
      continue;
    }
    const item = row.items[1 - d]!;
    const dir = dirs[d].get(parent(row.name));
    if (!dir) throw new Error("Missing destination folder");
    const actual = await fs.list(dir);
    if (actual.path !== dir || actual.skipped) throw new Error("Destination changed · " + dir);
    const target = await fs.target(dir, item.name);
    if (target.exists !== !!existing || (existing && target.path !== existing.path))
      throw new Error("Destination changed · " + target.path);
    signal.throwIfAborted();
    const policy = existing ? "overwrite" : "strict";
    if (item.is_dir) {
      await fs.mkdir(target.path);
      dirs[d].set(row.name, target.path);
    } else if (src !== null && dest !== null) {
      await stageFiles({ sid: src, entries: [item] }, dest, dir, "copy", policy);
    } else if (src !== null) await finish(api.sftpDownload(src, item.path, target.path, policy));
    else if (dest !== null) await finish(api.sftpUpload(dest, item.path, target.path, policy));
  }
}
