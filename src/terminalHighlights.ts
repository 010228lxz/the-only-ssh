import type { Terminal } from "@xterm/xterm";
import { maxLength, maxLines, paint, type Rule, type Hit } from "./highlights";
import { matcher } from "./outputRules";

// xterm owns parsing, including UTF-8, partial CSI/OSC, SGR state and screen
// switches. Only decorate text inside its DOM renderer. Never rewrite PTY data,
// the buffer, cell widths, selection or serialized scrollback.
export function decorateTerminal(term: Terminal, rules: Rule[], warn: (msg: string) => void) {
  const root = term.element?.querySelector<HTMLElement>(".xterm-rows");
  if (!root || !rules.length) return;
  const engine = matcher(rules, warn);
  const observer = new MutationObserver(schedule);
  const watch = () => observer.observe(root, { childList: true, subtree: true });
  const painted = new WeakMap<Element, string>();
  let frame = 0;
  let cache = new Map<string, Hit[]>();
  let requested: string[] = [];
  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }
  function clear(node: Element = root!) {
    for (const tag of node.querySelectorAll("[data-highlight]")) tag.replaceWith(tag.textContent || "");
  }
  function render() {
    frame = 0;
    observer.disconnect();
    const buffer = term.buffer.active;
    if (buffer.type !== "normal") { clear(); watch(); return; }
    const lines: string[] = [];
    const rows = Array.from(root!.children).slice(0, maxLines);
    const positions = rows.map((row, index) => {
      if (!index || !buffer.getLine(buffer.viewportY + index)?.isWrapped) lines.push("");
      const line = lines.length - 1;
      const offset = lines[line].length;
      if (offset <= maxLength) lines[line] += (row.textContent || "").replace(/\xa0/g, " ");
      return { line, offset };
    });
    rows.forEach((row, i) => {
      const { line, offset } = positions[i];
      const hits = cache.get(lines[line]);
      if (!hits?.length) {
        if (painted.has(row)) { clear(row); painted.delete(row); }
        return;
      }
      const signature = offset + ":" + JSON.stringify(hits);
      if (painted.get(row) === signature && row.querySelector("[data-highlight]")) return;
      clear(row);
      painted.set(row, signature);
      let at = offset;
      for (const cell of row.children) {
        const text = cell.textContent || "";
        const before = at;
        at += text.length;
        let cursor = 0;
        const fragment = document.createDocumentFragment();
        for (const hit of hits) {
          if (hit.start >= at) break;
          if (hit.end <= before) continue;
          const start = Math.max(0, hit.start - before);
          fragment.append(text.slice(cursor, start));
          const tag = document.createElement("i");
          tag.dataset.highlight = "";
          Object.assign(tag.style, paint(rules[hit.rule].style), { fontStyle: "inherit" });
          cursor = Math.min(text.length, hit.end - before);
          tag.textContent = text.slice(start, cursor);
          fragment.append(tag);
        }
        if (cursor) {
          fragment.append(text.slice(cursor));
          cell.replaceChildren(fragment);
        }
      }
    });
    watch();
    if (lines.length === requested.length && lines.every((line, i) => requested[i] === line)) return;
    requested = lines;
    engine.match(lines, hits => {
      cache = new Map(lines.map((line, i) => [line, hits[i]]));
      schedule();
    });
  }
  const change = term.buffer.onBufferChange(schedule);
  watch();
  schedule();
  return () => {
    observer.disconnect();
    change.dispose();
    cancelAnimationFrame(frame);
    engine.dispose();
    clear();
  };
}
