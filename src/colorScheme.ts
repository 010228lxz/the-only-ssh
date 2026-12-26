import type { ITheme } from "@xterm/xterm";

export type ColorScheme = {
  name: string;
  colors: ITheme & { background: string; foreground: string };
};

const keys = [
  "cursor", "cursorAccent", "selectionBackground", "selectionForeground", "selectionInactiveBackground",
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

// A single Windows Terminal scheme uses a few different names from xterm.
const aliases: Record<string, string> = {
  cursor: "cursorColor", magenta: "purple", brightMagenta: "brightPurple",
};

function hex(value: unknown, key: string) {
  if (typeof value === "string") {
    if (/^#[\da-f]{3}$/i.test(value)) return "#" + [...value.slice(1)].map(c => c + c).join("");
    if (/^#[\da-f]{6}$/i.test(value)) return value;
    if (key.startsWith("selection") && /^#[\da-f]{8}$/i.test(value)) return value;
  }
  throw new Error(`Use a hex color such as #aabbcc for “${key}”.`);
}

// Only pass known color strings to the renderer, never arbitrary JSON or CSS.
export function readScheme(input: unknown, fallbackName: string): ColorScheme {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !("background" in input && "foreground" in input)) {
    throw new Error("Choose one JSON scheme with background and foreground colors.");
  }
  const values = input as Record<string, unknown>;
  const name = (typeof values.name === "string" && values.name.trim() || fallbackName)
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 64);
  const colors: ColorScheme["colors"] = {
    background: hex(values.background, "background"),
    foreground: hex(values.foreground, "foreground"),
  };
  for (const key of keys) {
    const field = Object.hasOwnProperty.call(values, key) ? key : aliases[key];
    if (field && Object.hasOwnProperty.call(values, field)) colors[key] = hex(values[field], field);
  }
  return { name: name || "Imported scheme", colors };
}

export function rgb(value: string) {
  return [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16));
}

export function isLight(value: string) {
  const [red, green, blue] = rgb(value);
  return red * .299 + green * .587 + blue * .114 >= 145;
}
