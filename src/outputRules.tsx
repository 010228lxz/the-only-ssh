import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { leaves } from "./layout";
import { useStore } from "./store";
import { maxLength, maxLines, paint, useHighlights, type Rule, type Hit } from "./highlights";

export function useOutputRules(sid: string) {
  const all = useHighlights(s => s.rules);
  const host = useStore(s => s.sessions.find(x => x.id === sid)?.hostId);
  const tabs = useStore(s => s.tabs);
  return useMemo(() => {
    const ids = tabs.map(leaves).find(group => group.includes(sid)) ?? [sid];
    return all.filter(r => r.enabled && (r.scope === "global" || r.scope === "host:" + host ||
      ids.some(id => r.scope === "tab:" + id)));
  }, [all, host, tabs, sid]);
}

// At most one batch in flight and one pending per visible consumer. A slow
// rule is suspended until the rule set changes, preserving all other rules.
export function matcher(rules: Rule[], warn: (message: string) => void) {
  type Batch = { lines: string[]; done: (hits: Hit[][]) => void };
  let worker: Worker | undefined, active: Batch | undefined, pending: Batch | undefined;
  let timer = 0, running = -1, stopped = false;
  const skip = new Set<number>();
  function suspend(index: number) {
    skip.add(index);
    warn("Highlight “" + rules[index].name + "” took too long and was paused. Simplify its pattern.");
  }
  function reset() {
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  }
  function timeout() {
    reset();
    if (running < 0) {
      stopped = true;
      warn("Highlight worker unavailable. Output will remain unstyled.");
      return;
    }
    suspend(running);
    const retry = pending || active;
    active = pending = undefined;
    if (retry) run(retry);
  }
  function run(batch: Batch) {
    if (stopped) return;
    if (active) { pending = batch; return; }
    active = batch;
    running = -1;
    if (!worker) {
      worker = new Worker(new URL("./highlights.worker.ts", import.meta.url), { type: "module" });
      worker.onerror = timeout;
      worker.onmessage = ({ data }) => {
        if (data.running !== undefined) {
          running = data.running;
          clearTimeout(timer);
          timer = window.setTimeout(timeout, 200);
        } else if (data.slow !== undefined) suspend(data.slow);
        else {
          clearTimeout(timer);
          active?.done(data.hits);
          active = undefined;
          const next = pending;
          pending = undefined;
          if (next) run(next);
        }
      };
    }
    timer = window.setTimeout(timeout, 3000);
    worker.postMessage({ rules, lines: batch.lines, skip: [...skip] });
  }
  return {
    match(lines: string[], done: Batch["done"]) {
      if (!rules.length) return;
      run({ lines: lines.slice(0, maxLines).map(line => line.length > maxLength ? "" : line), done });
    },
    dispose() { stopped = true; reset(); active = pending = undefined; },
  };
}

export function useMatches(rules: Rule[], lines: string[], warn: (message: string) => void) {
  const [result, setResult] = useState<{ rules: Rule[]; lines: string[]; hits: Hit[][] }>();
  const engine = useRef<ReturnType<typeof matcher> | undefined>(undefined);
  useEffect(() => {
    engine.current = matcher(rules, warn);
    return () => engine.current?.dispose();
  }, [rules, warn]);
  useEffect(() => {
    if (rules.length) engine.current?.match(lines, hits => setResult({ rules, lines, hits }));
  }, [lines, rules, warn]);
  return result?.rules === rules && result.lines === lines ? result.hits : [];
}

export function highlighted(text: string, rules: Rule[], hits?: Hit[], offset = 0) {
  if (!hits?.length) return text;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const hit of hits) {
    const start = Math.max(0, hit.start - offset), end = Math.min(text.length, hit.end - offset);
    if (start >= end) continue;
    parts.push(text.slice(at, start), <span key={start} data-highlight="" style={paint(rules[hit.rule].style)}>
      {text.slice(start, end)}</span>);
    at = end;
  }
  parts.push(text.slice(at));
  return parts;
}

// The layout stores pane trees without tab IDs. Anchor temporary rules to
// a pane and transfer them on reconnect or when a sibling survives a close.
export function trackHighlightTabs() {
  return useStore.subscribe((next, old) => {
    if (next.tabs === old.tabs) return;
    const { rules } = useHighlights.getState();
    const live = new Set(next.tabs.flatMap(leaves));
    let changed = false;
    const updated = rules.flatMap(rule => {
      if (!rule.scope.startsWith("tab:")) return [rule];
      const id = rule.scope.slice(4);
      if (live.has(id)) return [rule];
      changed = true;
      const group = old.tabs.map(leaves).find(ids => ids.includes(id));
      const at = old.sessions.findIndex(s => s.id === id);
      const replacement = next.sessions[at];
      const anchor = old.sessions.length === next.sessions.length && replacement &&
        !old.sessions.some(s => s.id === replacement.id) ? replacement.id : group?.find(s => live.has(s));
      return anchor ? [{ ...rule, scope: "tab:" + anchor }] : [];
    });
    if (changed) useHighlights.setState({ rules: updated });
  });
}
