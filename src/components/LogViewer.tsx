import { highlighted, useMatches, useOutputRules } from "../outputRules";
import { useStore } from "../store";
import { AppButton } from "./AppButton";
import { GlassSelect } from "./liquid-glass/glass-select";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, ChevronDown, ChevronUp, Pause, Play } from "lucide-react";
import { serverCommand, type AdminTab } from "../admin";
import { errorMessage } from "../errors";
import "./logs.css";

const levels = {
  Errors: /\b(err(?:or)?|fatal|critical|panic|failed|failure|emerg|crit)\b/i,
  Warnings: /\bwarn(?:ing)?\b/i,
  Info: /\b(info|notice)\b/i,
  Debug: /\b(debug|trace)\b/i,
};
const levelOptions = [
  { value: "", label: "All levels" },
  ...Object.keys(levels).map(label => ({ value: label, label })),
];

function useLogTail(sid: string, tab: AdminTab, id: string) {
  const [text, setText] = useState<string>();
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (paused) return;
    let active = true;
    let timer: number;
    async function refresh() {
      try {
        const snapshot = await serverCommand(sid, tab, "logs", id, () => active);
        if (!active) return;
        // Each read is a complete bounded tail. Appending would duplicate
        // messages and hide legitimate repeated entries.
        setText(snapshot.replace(/\x1b\[[0-9;:]*m/g, ""));
        timer = window.setTimeout(refresh, 2000);
      } catch (e) {
        if (active) setError(errorMessage(e) || "Unable to refresh logs.");
      }
    }
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [sid, tab, id, paused, retry]);

  return { text, error, paused, toggle: () => setPaused(!paused), retry: () => {
    setError("");
    setRetry((n) => n + 1);
  } };
}

type Props = { sid: string; tab: AdminTab; entry: { id: string; name: string }; back: () => void };

export default function LogViewer({ sid, tab, entry, back }: Props) {
  const tail = useLogTail(sid, tab, entry.id);
  const [follow, setFollow] = useState(true);
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<keyof typeof levels | "">("");
  const [only, setOnly] = useState(false);
  const [selected, setSelected] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLElement>(null);

  const { rows, count } = useMemo(() => {
    const needle = query.toLowerCase();
    const lines = tail.text ? tail.text.replace(/\r?\n$/, "").split(/\r?\n/).slice(-150) : [];
    let count = 0;
    const rows = lines.flatMap((line, index) => {
      if (level && !levels[level].test(line)) return [];
      const at = needle ? line.toLowerCase().indexOf(needle) : -1;
      if (at < 0 && needle && only) return [];
      return [{ line, index, at, match: at < 0 ? -1 : count++ }];
    });
    return { rows, count };
  }, [tail.text, level, query, only]);

  const rules = useOutputRules(sid);
  const lines = useMemo(() => rows.map(row => row.line), [rows]);
  const hits = useMatches(rules, lines, useStore.getState().showToast);
  const position = Math.min(selected, count - 1);
  const move = (step: number) => {
    if (!count) return;
    setFollow(false);
    setSelected((position + step + count) % count);
  };
  useLayoutEffect(() => {
    const view = output.current;
    if (view && follow) view.scrollTop = view.scrollHeight;
  }, [rows, follow]);
  useLayoutEffect(() => {
    if (!follow) current.current?.scrollIntoView({ block: "nearest" });
  }, [query, level, only, position, follow]);
  useEffect(() => {
    const find = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        search.current?.select();
      }
    };
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, []);

  const status = tail.error ? "Stopped" : tail.paused ? "Paused" : tail.text == null ? "Connecting…" : "Live";
  return (
    <section className="live-logs" aria-label={`Logs for ${entry.name}`}>
      <div className="op-line">
        <div>
          <b>{entry.name}</b>
          <small role="status">
            <span className={status === "Live" ? "op-up" : undefined}>{status}</span>
            {" · Last 150 lines · Refresh every 2s"}
          </small>
        </div>
        {tail.error ? (
          <AppButton className="btn-ghost" onClick={tail.retry}>Retry</AppButton>
        ) : (
          <AppButton className="btn-ghost" onClick={tail.toggle}>
            {tail.paused ? <Play size={14} /> : <Pause size={14} />}
            {tail.paused ? "Resume" : "Pause"}
          </AppButton>
        )}
        <AppButton className="btn-ghost" aria-pressed={follow} onClick={() => setFollow(!follow)}
          title="Scroll to the newest log line as updates arrive">
          <ArrowDownToLine size={15} /> Follow
        </AppButton>
        <AppButton className="btn-ghost" onClick={back}>Back</AppButton>
      </div>
      <div className="log-controls">
        <div className="log-search">
          <input type="search" placeholder="Search logs" aria-label="Search logs" ref={search} value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (e.target.value) setFollow(false);
              setSelected(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) move(e.shiftKey ? -1 : 1);
              if (e.key === "Escape" && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }
            }} />
          {query && <small aria-live="polite">{position + 1} / {count}</small>}
          <AppButton className="icon-btn" title="Previous matching line" disabled={!count} onClick={() => move(-1)}>
            <ChevronUp size={16} />
          </AppButton>
          <AppButton className="icon-btn" title="Next matching line" disabled={!count} onClick={() => move(1)}>
            <ChevronDown size={16} />
          </AppButton>
        </div>
        <AppButton className="btn-ghost" aria-pressed={only} onClick={() => setOnly(!only)}>Matches only</AppButton>
        <GlassSelect className="glass-ui compact-select" label="Filter log level" hideLabel
          title="Filter lines by severity keywords in the log text" options={levelOptions}
          value={level} onValueChange={next => {
            setLevel((next ?? "") as typeof level);
            setSelected(0);
          }} />
      </div>
      {tail.error && <div className="form-error" role="alert">{tail.error}</div>}
      <div className="op-log" role="region" aria-label="Log output" tabIndex={0} ref={output}
        onScroll={(e) => {
          const view = e.currentTarget;
          if (view.scrollHeight - view.scrollTop - view.clientHeight > 4) setFollow(false);
        }}>
        {rows.map(({ line, index, at, match }, i) => (
          <div className="log-row" key={index}>
            {at < 0 ? highlighted(line, rules, hits[i]) : <>
              {highlighted(line.slice(0, at), rules, hits[i])}
              <mark aria-current={match === position} ref={match === position ? current : undefined}>
                {line.slice(at, at + query.length)}
              </mark>
              {highlighted(line.slice(at + query.length), rules, hits[i], at + query.length)}
            </>}
          </div>
        ))}
        {!rows.length && (
          <small>{tail.text == null ? (tail.error || tail.paused ? "No log data" : "Loading logs…")
            : tail.text ? "No lines match these filters" : "No log entries"}</small>
        )}
      </div>
    </section>
  );
}
