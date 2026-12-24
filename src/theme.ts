import type { ITheme } from "@xterm/xterm";
import { create } from "zustand";

export const themeNames = {
  system: "Follow system",
  light: "Light",
  dark: "Dark",
  black: "Pure black",
  glass: "Frosted matte glass",
};
export type ThemePref = keyof typeof themeNames;
type Palette = Exclude<ThemePref, "system">;

const dark: ITheme = {
  background: "#151619", foreground: "#dbdfe8", cursor: "#7ee3bc", cursorAccent: "#151619",
  selectionBackground: "#6197e55c",
  black: "#42454c", red: "#ff8585", green: "#7ee3bc", yellow: "#f3bf87",
  blue: "#8bb9ff", magenta: "#cca9ff", cyan: "#76d9f6", white: "#dbdfe8",
  brightBlack: "#999fac", brightRed: "#ff9a94", brightGreen: "#98f5c8", brightYellow: "#ffdf99",
  brightBlue: "#b5d1ff", brightMagenta: "#dfc6ff", brightCyan: "#a6edff", brightWhite: "#ffffff",
};
export const terminalThemes: Record<Palette, ITheme> = {
  dark,
  light: {
    background: "#ffffff", foreground: "#2d3340", cursor: "#087353", cursorAccent: "#ffffff",
    selectionBackground: "#448aff44",
    black: "#151619", red: "#bb202c", green: "#087353", yellow: "#94560f",
    blue: "#285fbe", magenta: "#8550bc", cyan: "#006f83", white: "#69717e",
    brightBlack: "#686f7d", brightRed: "#cd3030", brightGreen: "#00815d", brightYellow: "#a15d00",
    brightBlue: "#145ce0", brightMagenta: "#9239bc", brightCyan: "#00738c", brightWhite: "#828893",
  },
  black: {
    ...dark, background: "#000000", foreground: "#ffffff", cursor: "#ffffff",
    cursorAccent: "#000000", white: "#f5f5f5", brightBlack: "#bfc3cc",
    red: "#ff9696", green: "#7afcb0", blue: "#94caff", yellow: "#ffe583",
  },
  // xterm requires an explicit alpha channel. The CSS surface behind the
  // renderer supplies the tint so that padding and cells match.
  glass: { ...dark, background: "#10161f00", foreground: "#f3f6fc", cursor: "#95e7ff", brightBlack: "#bcc6d6" },
};

export const DEFAULT_FONT = 16;
export const MIN_FONT = 9;
export const MAX_FONT = 40;
const mq = window.matchMedia("(prefers-color-scheme: dark)");
const resolve = (theme: ThemePref): Palette => theme === "system" ? (mq.matches ? "dark" : "light") : theme;
const readTheme = (value: string | null, fallback: ThemePref): ThemePref =>
  value && Object.hasOwnProperty.call(themeNames, value) ? value as ThemePref : fallback;
const saved = localStorage.getItem("linuxssh.theme");
const font = Number(localStorage.getItem("linuxssh.fontSize"));
const sync = localStorage.getItem("linuxssh.syncThemes");

interface Appearance {
  app: ThemePref;
  terminal: ThemePref;
  synced: boolean;
  fontSize: number;
  palette: Palette;
}
const initial = {
  app: readTheme(saved, "system"),
  terminal: readTheme(localStorage.getItem("linuxssh.terminalTheme"), "dark"),
  // Existing explicit light/system preferences previously had a dark terminal.
  synced: sync == null ? !saved || saved === "dark" : sync === "1",
  fontSize: Number.isInteger(font) && font >= MIN_FONT && font <= MAX_FONT ? font : DEFAULT_FONT,
};

function apply(prefs: Omit<Appearance, "palette">) {
  const app = resolve(prefs.app);
  const palette = prefs.synced ? app : resolve(prefs.terminal);
  const root = document.documentElement;
  root.dataset.theme = app === "light" ? "light" : "dark";
  root.dataset.uiTheme = app;
  root.dataset.terminalTheme = palette;
  root.style.setProperty("--term-bg", terminalThemes[palette].background!);
  return palette;
}

export const useAppearance = create<Appearance>(() => ({ ...initial, palette: apply(initial) }));
export const getThemePref = () => useAppearance.getState().app;
export const setThemePref = (app: ThemePref) => changeAppearance({ app });

export function changeAppearance(patch: Partial<Omit<Appearance, "palette">>) {
  const next = { ...useAppearance.getState(), ...patch };
  if (!Number.isFinite(next.fontSize)) return;
  next.fontSize = Math.max(MIN_FONT, Math.min(MAX_FONT, Math.round(next.fontSize)));
  useAppearance.setState({ ...next, palette: apply(next) });
  localStorage.setItem("linuxssh.theme", next.app);
  localStorage.setItem("linuxssh.terminalTheme", next.terminal);
  localStorage.setItem("linuxssh.syncThemes", next.synced ? "1" : "0");
  localStorage.setItem("linuxssh.fontSize", String(next.fontSize));
}

export function adjustFontSize(delta: number) {
  if (delta === 0 || delta === 1 || delta === -1) {
    changeAppearance({ fontSize: delta === 0 ? DEFAULT_FONT : useAppearance.getState().fontSize + delta });
  }
}

export function initTheme() {
  mq.addEventListener("change", () => {
    useAppearance.setState({ palette: apply(useAppearance.getState()) });
  });
}
