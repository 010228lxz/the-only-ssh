import { create } from "zustand";
import type { Terminal } from "@xterm/xterm";
import type { SessionInfo } from "./types";
import { terminals } from "./util";

const storage = "linuxssh.commandHistory.v1";
type Entry = { id: string; host: string; cwd: string; text: string; time: number; count: number; exit?: number };
type Data = { enabled: string[]; entries: Entry[]; ignore: string };
const defaults: Data = { enabled: [], entries: [], ignore: "" };
const privateText =
  /(password|passwd|passphrase|secret|token|api[_-]?key|private[_-]?key|bearer\s|authorization:|credential|sshpass|BEGIN .*KEY|:\/\/[^/\s]+@|(?:^|\s)(?:-p\S+|--pass\S*|-u\s+\S+:\S+)|(?:^|\s)[\w]+=[^\s]+|[\w+/=-]{32,})/i;
const invalid = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;
export const safeLine = (text: string) =>
  !!text && text.length <= 2048 && !invalid.test(text) && !privateText.test(text);
function read(): Data {
  try {
    const data: Data = JSON.parse(localStorage.getItem(storage) || "null");
    if (Array.isArray(data?.enabled) && Array.isArray(data.entries) && typeof data.ignore === "string")
      return {
        ...data,
        entries: data.entries
          .filter((e) => typeof e?.text === "string" && safeLine(e.text) && typeof e.cwd === "string")
          .slice(0, 1000),
      };
  } catch {}
  return defaults;
}
export const useHistory = create<Data>(() => read());
export function updateHistory(patch: Partial<Data>) {
  const data = { ...useHistory.getState(), ...patch };
  try {
    localStorage.setItem(storage, JSON.stringify(data));
    useHistory.setState(data);
    return true;
  } catch {
    return false;
  }
}

// Recording consent is for a particular account and endpoint.
export function forgetHostHistory(host: string) {
  const { enabled, entries } = useHistory.getState();
  if (!enabled.includes(host) && !entries.some((e) => e.host === host)) return;
  const patch = { enabled: enabled.filter((id) => id !== host), entries: entries.filter((e) => e.host !== host) };
  if (!updateHistory(patch)) useHistory.setState(patch);
}

// Read only the rendered, echoed command at Enter. Never buffer raw input,
// paste data, prompt responses, or terminal output for a history search.
export function watchHistory(term: Terminal, session: SessionInfo) {
  let prompt: { line: number; col: number } | undefined;
  let integrated = false;
  let last: string | undefined;
  const host = session.hostId;
  term.parser.registerOscHandler(133, (value) => {
    const [mark, code] = value.split(";");
    const b = term.buffer.active;
    if (mark === "B") {
      integrated = true;
      prompt = { line: b.baseY + b.cursorY, col: b.cursorX };
    }
    if (mark === "A" || mark === "C" || mark === "D") prompt = undefined;
    if (mark === "D" && last) {
      const data = useHistory.getState();
      if (data.enabled.includes(host) && /^\d{1,3}$/.test(code)) {
        updateHistory({ entries: data.entries.map((e) => (e.id === last ? { ...e, exit: Number(code) } : e)) });
      }
      last = undefined;
    }
    return false;
  });
  term.onKey(({ key }) => {
    if (key !== "\r") return;
    last = undefined;
    const data = useHistory.getState();
    if (!data.enabled.includes(host)) return;
    const b = term.buffer.active;
    if (b.type !== "normal") return;
    const y = b.baseY + b.cursorY;
    const line = b.getLine(y);
    if (!line || line.isWrapped) return;
    const visible = line.translateToString(true);
    if (/(pass(word|phrase)?|pin|verification code|otp|token|secret)\s*[:?]/i.test(visible)) return;
    let text: string | undefined;
    if (integrated) {
      if (!prompt || prompt.line !== y) return;
      text = line.translateToString(true, prompt.col);
      prompt = undefined;
    } else {
      text = visible.match(/^(?:\S{0,128})?[$#%❯>] (.+)$/u)?.[1];
    }
    if (
      !text ||
      text.startsWith(" ") ||
      !safeLine(text) ||
      data.ignore.split(",").some((v) => v.trim() && text!.toLowerCase().includes(v.trim().toLowerCase()))
    )
      return;
    const cwd = terminals.get(session.id)?.cwd ?? "";
    const same = (e: Entry) => e.host === host && e.cwd === cwd && e.text === text;
    const count = (data.entries.find(same)?.count ?? 0) + 1;
    last = crypto.randomUUID();
    const row = { host, cwd, text, time: Date.now(), count, id: last };
    updateHistory({ entries: [row, ...data.entries.filter((e) => !same(e))].slice(0, 1000) });
  });
}
