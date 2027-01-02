import { create } from "zustand";

export type Rule = {
  name: string;
  pattern: string;
  flags: string;
  scope: string;
  enabled: boolean;
  style: { color?: string; backgroundColor?: string; bold: boolean; underline: boolean };
};
export type Hit = { start: number; end: number; rule: number };
export const maxLines = 200, maxLength = 4096, maxRules = 32;
const key = "linuxssh.highlights.v1";

export function patternError({ pattern, flags }: Rule) {
  if (!pattern || pattern.length > 256) return "Use a pattern of 1–256 characters.";
  if (!/^i?u?$/.test(flags)) return "Supported flags are i and u.";
  try { new RegExp(pattern, flags); }
  catch { return "Invalid regular expression. Check escapes, groups and brackets."; }
}

export function parseRules(raw: string): Rule[] {
  if (raw.length > 65536) throw Error("Rule file is too large.");
  const data = JSON.parse(raw);
  if (!Array.isArray(data) || data.length > maxRules) throw Error("Expected a JSON array of up to 32 rules.");
  return data.map((item, i) => {
    const invalid = () => Error("Invalid highlight rule " + (i + 1) + ".");
    if (!item || typeof item !== "object") throw invalid();
    const { name, pattern, flags, scope, enabled, style } = item;
    if (typeof name !== "string" || !name.trim() || name.length > 48 ||
        typeof pattern !== "string" || typeof flags !== "string" || patternError(item) ||
        typeof scope !== "string" || !/^(global|host:[^\s]{1,128})$/.test(scope) ||
        typeof enabled !== "boolean" || !style || typeof style.bold !== "boolean" ||
        typeof style.underline !== "boolean") throw invalid();
    const { color, backgroundColor, bold, underline } = style;
    for (const value of [color, backgroundColor]) {
      if (value !== undefined && (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value))) throw invalid();
    }
    return { name, pattern, flags, scope, enabled, style: { color, backgroundColor, bold, underline } };
  });
}

function load(): Rule[] {
  try { return parseRules(localStorage.getItem(key) || "[]"); }
  catch { return []; }
}
export const useHighlights = create(() => ({ rules: load() }));
export const persistent = (rules: Rule[]) => rules.filter(r => !r.scope.startsWith("tab:"));
export function saveHighlights(rules: Rule[]) {
  if (rules.length > maxRules) throw Error("Keep up to 32 rules.");
  localStorage.setItem(key, JSON.stringify(persistent(rules)));
  useHighlights.setState({ rules });
}

export function paint({ color, backgroundColor, bold, underline }: Rule["style"]) {
  return { color, backgroundColor, fontWeight: bold ? "bold" : undefined,
    textDecoration: underline ? "underline" : undefined };
}
