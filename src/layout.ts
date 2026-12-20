export type Axis = "right" | "down";
export type Pane = string | { axis: Axis; ratio: number; a: Pane; b: Pane };
export type Branch = Exclude<Pane, string>;
export type Split = { from: string; axis: Axis; ratio?: number };

export function leaves(p: Pane): string[] {
  return typeof p === "string" ? [p] : [...leaves(p.a), ...leaves(p.b)];
}

export function updateTree(p: Pane, target: Pane, value: Pane | null): Pane | null {
  if (p === target) return value;
  if (typeof p === "string") return p;
  const a = updateTree(p.a, target, value);
  const b = updateTree(p.b, target, value);
  if (!a || !b) return a ?? b;
  return a === p.a && b === p.b ? p : { ...p, a, b };
}

export function updateTabs(tabs: Pane[], target: Pane, value: Pane | null) {
  return tabs.map(t => updateTree(t, target, value)).filter((t): t is Pane => t !== null);
}

export function addPane(tabs: Pane[], sid: string, split?: Split, replace?: string) {
  if (replace) return updateTabs(tabs, replace, sid);
  if (!split || !tabs.some(t => leaves(t).includes(split.from))) return [...tabs, sid];
  return updateTabs(tabs, split.from, {
    axis: split.axis, ratio: split.ratio ?? 0.5, a: split.from, b: sid,
  });
}

export interface SavedPane {
  hostId: string;
  path: string;
  cwd?: string;
  mode?: import("./types").FileMode;
  follow?: boolean;
  fileSplit?: number;
  split?: { from: number; axis: Axis; ratio: number };
}

export interface Workspace {
  id: string;
  name: string;
  panes: SavedPane[];
  active: number;
  fileSplit: number;
  sidebar: boolean;
  fileFocus?: boolean;
}

export interface Snippet {
  id: string;
  name: string;
  folder: string;
  command: string;
}

// A tab starts with its leftmost leaf. Recreate outer divisions before splitting
// their children, referring only to earlier positions in this workspace.
export function capture(tabs: Pane[], active: string, describe: (sid: string) => SavedPane) {
  const panes: SavedPane[] = [];
  let focus = 0;
  function add(p: Pane, split?: SavedPane["split"]) {
    const sid = leaves(p)[0];
    const index = panes.length;
    if (sid === active) focus = index;
    panes.push({ ...describe(sid), split });
    return index;
  }
  function divide(p: Pane, index: number) {
    if (typeof p === "string") return;
    const next = add(p.b, { from: index, axis: p.axis, ratio: p.ratio });
    divide(p.a, index);
    divide(p.b, next);
  }
  for (const tab of tabs) divide(tab, add(tab));
  return { panes, active: focus };
}

// OSC 7 is untrusted terminal output. Keep directory data separate from input.
export function directoryFromOSC(data: string) {
  try {
    const url = new URL(data);
    if (url.protocol !== "file:") return;
    const path = decodeURIComponent(url.pathname);
    if (path.startsWith("/") && !/[\x00-\x1f\x7f-\x9f]/.test(path)) return path;
  } catch { /* malformed or partial escape sequence */ }
}

function readList<T>(key: string, valid: (item: T) => boolean): T[] {
  try {
    const list = JSON.parse(localStorage.getItem("linuxssh." + key) ?? "[]");
    return Array.isArray(list) ? list.filter(item => item && typeof item.id === "string" &&
      typeof item.name === "string" && valid(item)) : [];
  } catch { return []; }
}

export const readSnippets = () => readList<Snippet>("snippets", s =>
  typeof s.folder === "string" && typeof s.command === "string");
export const readWorkspaces = () => readList<Workspace>("workspaces", w =>
  Number.isInteger(w.active) && w.active >= 0 && Number.isFinite(w.fileSplit) &&
  typeof w.sidebar === "boolean" && Array.isArray(w.panes) && w.active < w.panes.length &&
  w.panes.every(({hostId, path, cwd, split, mode, fileSplit, follow}, i) =>
    typeof hostId === "string" && typeof path === "string" &&
    (!mode || ["hidden","dock","tab"].includes(mode)) &&
    (fileSplit === undefined || Number.isFinite(fileSplit) && fileSplit >= 25 && fileSplit <= 80) &&
    (follow === undefined || typeof follow === "boolean") &&
    (cwd === undefined || typeof cwd === "string") &&
    (!split || (Number.isInteger(split.from) && split.from >= 0 && split.from < i &&
      ["right", "down"].includes(split.axis) && split.ratio >= 0.1 && split.ratio <= 0.9))));
