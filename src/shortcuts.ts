import { create } from "zustand";
import { isMac } from "./util";

const mac = isMac();
const command = mac ? "Meta+" : "Ctrl+";
const app = mac ? command : "Ctrl+Shift+";

// Shortcuts only compete when they can be active together. For example,
// Command+D is both split right in a terminal and duplicate in the file list.
type Scope = "app" | "terminal" | "files" | "editor";
function binding(scope: Scope, name: string, key: string, aliases: string[] = []) {
  return { scope, name, key, aliases };
}
export const shortcuts = {
  palette: binding("app", "Command palette", app + "K"),
  history: binding("app", "Search command history", mac ? "Meta+Shift+R" : "Ctrl+Shift+R"),
  broadcast: binding("app", "Toggle live broadcast", mac ? "Meta+Shift+B" : "Ctrl+Shift+B"),
  find: binding("app", "Find in terminal", app + "F"),
  toggleSftp: binding("app", "Toggle SFTP dock", app + "J"),
  sftpTab: binding("app", "Open SFTP tab", mac ? "Meta+Shift+J" : "Ctrl+Alt+Shift+J"),
  fontIncrease: binding("app", "Increase font size", command + "Plus"),
  fontDecrease: binding("app", "Decrease font size", command + "-"),
  fontReset: binding("app", "Restore default font size", command + "0"),
  splitRight: binding("terminal", "Split right", app + "D"),
  splitDown: binding("terminal", "Split down", mac ? "Meta+Shift+D" : "Ctrl+Alt+Shift+D"),
  copy: binding("terminal", "Copy selection", app + "C",
    mac ? ["Meta+Shift+C", "Ctrl+Shift+C", "Ctrl+Insert"] : ["Ctrl+Insert"]),
  paste: binding("terminal", "Paste into terminal", app + "V",
    mac ? ["Meta+Shift+V", "Ctrl+Shift+V", "Ctrl+V", "Shift+Insert"] : ["Ctrl+V", "Shift+Insert"]),
  hidden: binding("files", "Show or hide hidden files", command + "Shift+."),
  selectFiles: binding("files", "Select all files", command + "A"),
  copyFiles: binding("files", "Copy files", command + "C"),
  pasteFiles: binding("files", "Paste files", command + "V"),
  duplicate: binding("files", "Duplicate selection", command + "D"),
  info: binding("files", "Get info", command + "I"),
  rename: binding("files", "Rename", "Enter"),
  preview: binding("files", "Toggle preview", "Space"),
  save: binding("editor", "Save file", command + "S"),
};
export type Shortcut = keyof typeof shortcuts;
export const actions = Object.keys(shortcuts) as Shortcut[];
type Bindings = Record<Shortcut, string>;
const defaults = Object.fromEntries(actions.map(id => [id, shortcuts[id].key])) as Bindings;
const storageKey = "linuxssh.shortcuts";

const symbols: Record<string, string> = {
  Plus: "+", ArrowLeft: "←", ArrowRight: "→", ArrowDown: "↓", ArrowUp: "↑",
  ...(mac ? { Meta: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" } : {}),
};

export function shortcutLabel(key: string) {
  const parts = key.split("+");
  if (mac && parts[0] === "Meta") {
    parts.shift();
    parts.splice(-1, 0, "Meta");
  }
  return parts.map(k => symbols[k] ?? k).join(mac ? "" : "+");
}

const punctuation: Record<string, string> = {
  Minus: "-", NumpadSubtract: "-", Period: ".", Comma: ",", Slash: "/", Semicolon: ";",
  Backquote: "`", Quote: "'", Backslash: "\\", BracketLeft: "[", BracketRight: "]",
};

// Store modifiers in a fixed order. Treat the standard +/- shortcuts on the
// number row and keypad identically, including Cmd+= and Cmd+Shift+=.
export function keyCombination(e: KeyboardEvent) {
  if (e.isComposing || e.getModifierState("AltGraph")) return "";
  const plus = e.key === "+" || e.key === "=" || e.code === "NumpadAdd";
  const base = plus ? "Plus" : punctuation[e.code] ??
    (/^Digit\d$/.test(e.code) ? e.code.slice(-1) :
      /^[a-z0-9]$/i.test(e.key) ? e.key.toUpperCase() :
        /^Key[A-Z]$/.test(e.code) ? e.code.slice(-1) : e.key === " " ? "Space" : e.key);
  if (/^(Shift|Meta|Control|Alt|AltGraph|CapsLock|Dead|Process|Unidentified)$/.test(base)) return "";
  return [e.metaKey && "Meta", e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && !plus && "Shift", base]
    .filter(Boolean).join("+");
}

function validKey(id: Shortcut, key: string) {
  if (key === "" || key === defaults[id]) return true;
  if (shortcuts[id].scope === "files" && ["Enter", "Space"].includes(key)) return true;
  const base = key.replace(/^(?:Meta\+)?(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?/, "");
  if (/^F(?:[1-9]|1\d|2[0-4])$/.test(base)) return true;
  if (!/^(?:Meta|Ctrl|Alt)\+/.test(key)) return false;
  return /^[A-Z0-9]$/.test(base) || Object.values(punctuation).includes(base) ||
    ["Plus", "Space", "Insert", "Enter", "Backspace", "Delete", "Home", "End",
      "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(base);
}

export function keysFor(id: Shortcut, bindings: Bindings) {
  const key = bindings[id];
  return key === defaults[id] ? [key, ...shortcuts[id].aliases] : key ? [key] : [];
}

function problem(id: Shortcut, bindings: Bindings) {
  const key = bindings[id];
  if (!validKey(id, key)) return "Use a modifier with a key, or a function key.";
  const { scope } = shortcuts[id];
  if (mac && ["Meta+,", "Meta+Q", "Meta+W", "Meta+H", "Meta+M", "Meta+Alt+H", "Meta+Ctrl+F",
    "Meta+X", "Meta+Z", "Meta+Shift+Z"].includes(key)) {
    return "This shortcut is already in use by the macOS menu.";
  }
  if (key === "Ctrl+C" && scope !== "files" && scope !== "editor") {
    return "Ctrl+C is reserved for copying selected text or interrupting a terminal process.";
  }
  const keys = keysFor(id, bindings);
  const conflict = actions.find(other => other !== id &&
    (scope === "app" || shortcuts[other].scope === "app" || shortcuts[other].scope === scope) &&
    keysFor(other, bindings).some(k => keys.includes(k)));
  if (conflict) return `Already in use by “${shortcuts[conflict].name}”. Change or clear it first.`;
}

function readBindings() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    const bindings = { ...defaults };
    for (const id of actions) {
      // Keep unrelated custom bindings when upgrading to the native Settings shortcut.
      if (typeof saved?.[id] === "string") bindings[id] = mac && saved[id] === "Meta+," ? "" : saved[id];
    }
    if (!actions.some(id => problem(id, bindings))) return bindings;
  } catch { /* Ignore malformed or inaccessible local preferences. */ }
  return defaults;
}

export const useShortcutsStore = create<Bindings>(() => readBindings());
export const useShortcutLabel = (id: Shortcut) => useShortcutsStore(s => shortcutLabel(s[id]));

export function saveShortcut(id?: Shortcut, key = id ? defaults[id] : "") {
  const next = id ? { ...useShortcutsStore.getState(), [id]: key } : defaults;
  const warning = id && problem(id, next);
  if (warning) return warning;
  try {
    const overrides = actions.filter(action => next[action] !== defaults[action]);
    if (overrides.length) localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(overrides.map(a => [a, next[a]]))));
    else localStorage.removeItem(storageKey);
  } catch {
    return "Could not save shortcuts on this device.";
  }
  useShortcutsStore.setState(next, true);
}

export function actionFor(e: KeyboardEvent, scope: Scope) {
  const key = keyCombination(e);
  if (!key) return;
  const bindings = useShortcutsStore.getState();
  return actions.find(id => shortcuts[id].scope === scope && keysFor(id, bindings).includes(key));
}
