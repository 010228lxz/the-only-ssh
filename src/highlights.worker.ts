import type { Rule, Hit } from "./highlights";

// Only this worker executes user patterns. The owner can terminate a single
// stuck RegExp.exec, which cannot be interrupted by a timer in this thread.
const compiled = new Map<string, RegExp>();
self.onmessage = ({ data }: MessageEvent<{ rules: Rule[]; lines: string[]; skip: number[] }>) => {
  const hits: Hit[][] = data.lines.map(() => []);
  let budget = 2048;
  for (const [rule, { pattern, flags }] of data.rules.entries()) {
    if (data.skip.includes(rule) || !budget) continue;
    self.postMessage({ running: rule });
    const start = performance.now();
    const key = flags + ":" + pattern;
    let regex = compiled.get(key);
    if (!regex) {
      regex = new RegExp(pattern, "g" + flags);
      compiled.set(key, regex);
    }
    for (const [index, line] of data.lines.entries()) {
      if (!line || hits[index].length >= 64) continue;
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      let attempts = 0;
      while (budget && attempts++ < 128 && hits[index].length < 64 && (match = regex.exec(line))) {
        const start = match.index, end = regex.lastIndex;
        if (start === end) {
          regex.lastIndex += regex.unicode && (line.codePointAt(start) ?? 0) > 65535 ? 2 : 1;
          continue;
        }
        // Never split a surrogate pair across two styled DOM nodes.
        if (/[\uDC00-\uDFFF]/.test(line.charAt(start)) || /[\uDC00-\uDFFF]/.test(line.charAt(end))) continue;
        if (hits[index].some(h => h.start < end && h.end > start)) continue;
        hits[index].push({ start, end, rule });
        budget--;
      }
      if (performance.now() - start > 40) {
        self.postMessage({ slow: rule });
        break;
      }
      if (!budget) break;
    }
  }
  for (const row of hits) row.sort((a, b) => a.start - b.start);
  self.postMessage({ hits });
};
