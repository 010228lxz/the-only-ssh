import type { ITheme } from "@xterm/xterm";
import { create } from "zustand";
import { isLight, readScheme, rgb, type ColorScheme } from "./colorScheme";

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
  glass: { ...dark, background: "#10161f", foreground: "#f3f6fc", cursor: "#95e7ff", brightBlack: "#bcc6d6" },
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

const optionsKey = "linuxssh.terminalOptions.v1";
const fonts = "SFMono-Regular, Menlo, Monaco, 'Cascadia Code', 'JetBrains Mono', Consolas, 'Courier New', monospace";
export const validFont = (value: string) => /^[\p{L}\p{M}\p{N} ._+()#-]{0,96}$/u.test(value);
export const terminalFont = (value: string) => value ? `"${value}", ${fonts}` : fonts;

export const defaultOptions = {
  fontFamily: "", lineHeight: 1.32, opacity: null as number | null, scheme: "",
};

function readOptions() {
  const schemes: ColorScheme[] = [];
  try {
    const data = JSON.parse(localStorage.getItem(optionsKey) || "{}");
    if (Array.isArray(data.schemes)) {
      for (const entry of data.schemes) {
        try {
          const scheme = readScheme(entry, "");
          if (!schemes.some(s => s.name === scheme.name)) schemes.push(scheme);
        } catch { /* Skip a damaged scheme without losing the others. */ }
      }
    }
    return {
      schemes,
      scheme: schemes.find(s => s.name === data.scheme)?.name ?? "",
      fontFamily: typeof data.fontFamily === "string" && validFont(data.fontFamily) ? data.fontFamily : "",
      lineHeight: Number.isFinite(data.lineHeight) && data.lineHeight >= 1 && data.lineHeight <= 2
        ? data.lineHeight : defaultOptions.lineHeight,
      opacity: Number.isInteger(data.opacity) && data.opacity >= 30 && data.opacity <= 100 ? data.opacity : null,
    };
  } catch { return { ...defaultOptions, schemes }; }
}

interface Preferences {
  app: ThemePref;
  terminal: ThemePref;
  synced: boolean;
  fontSize: number;
  fontFamily: string;
  lineHeight: number;
  opacity: number | null;
  scheme: string;
  schemes: ColorScheme[];
}
type Appearance = Preferences & { palette: Palette; saveFailed: boolean };
const initial = {
  ...readOptions(),
  app: readTheme(saved, "system"),
  terminal: readTheme(localStorage.getItem("linuxssh.terminalTheme"), "dark"),
  // Existing explicit light/system preferences previously had a dark terminal.
  synced: sync == null ? !saved || saved === "dark" : sync === "1",
  fontSize: Number.isInteger(font) && font >= MIN_FONT && font <= MAX_FONT ? font : DEFAULT_FONT,
};

const activeScheme = (prefs: Preferences) =>
  prefs.synced ? undefined : prefs.schemes.find(s => s.name === prefs.scheme);

export function terminalOpacity(prefs: Preferences & { palette: Palette }) {
  return prefs.opacity ?? (prefs.palette === "glass" ? 85 : 100);
}

export function terminalColors(prefs: Preferences & { palette: Palette }) {
  const base = terminalThemes[prefs.palette];
  const colors = activeScheme(prefs)?.colors;
  return colors ? {
    ...base, cursor: colors.foreground, cursorAccent: colors.background, ...colors,
  } : base;
}

export function rendererTheme(prefs: Appearance) {
  const colors = terminalColors(prefs);
  // Paint the background on the card once so terminal cells and padding match.
  return terminalOpacity(prefs) < 100 ? { ...colors, background: colors.background + "00" } : colors;
}

function apply(prefs: Preferences) {
  const app = resolve(prefs.app);
  const scheme = activeScheme(prefs);
  const palette: Palette = scheme ? (isLight(scheme.colors.background) ? "light" : "dark")
    : prefs.synced ? app : resolve(prefs.terminal);
  const background = scheme?.colors.background ?? terminalThemes[palette].background!;
  const opacity = terminalOpacity({ ...prefs, palette });
  const root = document.documentElement;
  root.dataset.theme = app === "light" ? "light" : "dark";
  root.dataset.uiTheme = app;
  root.dataset.terminalTheme = palette;
  root.dataset.translucentTerminal = String(opacity < 100);
  root.style.setProperty("--term-opaque", background);
  root.style.setProperty("--term-fg", scheme?.colors.foreground ?? terminalThemes[palette].foreground!);
  root.style.setProperty("--term-bg", opacity === 100 ? background : `rgb(${rgb(background).join(" ")} / ${opacity}%)`);
  return palette;
}

export const useAppearance = create<Appearance>(() => ({ ...initial, palette: apply(initial), saveFailed: false }));
export const getThemePref = () => useAppearance.getState().app;
export const setThemePref = (app: ThemePref) => changeAppearance({ app });

export function changeAppearance(patch: Partial<Preferences>) {
  const next = { ...useAppearance.getState(), ...patch };
  if (!Number.isFinite(next.fontSize)) return;
  next.fontSize = Math.max(MIN_FONT, Math.min(MAX_FONT, Math.round(next.fontSize)));
  let saveFailed = false;
  try {
    const { fontFamily, lineHeight, opacity, scheme, schemes } = next;
    localStorage.setItem(optionsKey, JSON.stringify({
      fontFamily, lineHeight, opacity, scheme, schemes: schemes.map(s => ({ name: s.name, ...s.colors })),
    }));
    localStorage.setItem("linuxssh.theme", next.app);
    localStorage.setItem("linuxssh.terminalTheme", next.terminal);
    localStorage.setItem("linuxssh.syncThemes", next.synced ? "1" : "0");
    localStorage.setItem("linuxssh.fontSize", String(next.fontSize));
  } catch { saveFailed = true; }
  useAppearance.setState({ ...next, palette: apply(next), saveFailed });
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

// Detached windows follow the main window without writing its preferences.
export function applyWindowAppearance(prefs: Appearance) {
  const next = { ...initial, ...prefs };
  useAppearance.setState({ ...next, palette: apply(next) });
}
