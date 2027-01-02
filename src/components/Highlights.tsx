import { useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Plus, Trash2, ArrowUp, ArrowDown, Pencil, FileUp, FileDown } from "lucide-react";
import { maxLines, maxLength, parseRules, patternError, persistent, saveHighlights, useHighlights, type Rule } from "../highlights";
import { highlighted, useMatches } from "../outputRules";
import { useStore } from "../store";
import { terminalColors, useAppearance } from "../theme";
import { leaves } from "../layout";
import { errorMessage } from "../errors";
import { sessionTitle } from "../util";
import { AppButton } from "./AppButton";
import { FormSelect } from "./FormSelect";
import "./highlights.css";

function builtins(light: boolean): Rule[] {
  return [
    ["Errors", "\\b(?:error|fatal|panic|critical|failed)\\b", "#ff6478", "#c62041"],
    ["Warnings", "\\bwarn(?:ing)?\\b", "#e69921", "#975600"],
    ["Info", "\\b(?:info|notice|debug|trace)\\b", "#22b998", "#08745d"],
    ["IPv4", "\\b(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\b", "#439bfa", "#1260b4"],
    ["IPv6", "(?<![\\da-f:])(?=[\\da-f:]*::|(?:[\\da-f]{1,4}:){7})(?:[\\da-f]{0,4}:){2,7}[\\da-f]{0,4}(?![\\da-f:])", "#439bfa", "#1260b4"],
    ["HTTP status", "\\b[1-5]\\d{2}\\b", "#ba80ef", "#8535ac"],
    ["UUID", "\\b[\\da-f]{8}-(?:[\\da-f]{4}-){3}[\\da-f]{12}\\b", "#b880ed", "#813cae"],
    ["Paths", "(?:~?\\/|[A-Z]:\\\\)[^\\s<>]+", "#27b6a1", "#007667"],
    ["URLs", "https?://[^\\s<>\"']+", "#398de1", "#1260b4"],
  ].map(([name, pattern, darkColor, lightColor]) => ({
    name, pattern, enabled: true, flags: "i", scope: "global",
    style: { color: light ? lightColor : darkColor, bold: name === "Errors", underline: name === "URLs" },
  }));
}

const sample = `INFO  192.168.1.10  GET https://example.org/api  200
WARN  fe80::1  retrying /var/log/app.log
ERROR  503  request 6b671e48-4c2d-410a-b83f-406324e65173`;

export default function Highlights() {
  const rules = useHighlights(s => s.rules);
  const tabs = useStore(s => s.tabs);
  const sessions = useStore(s => s.sessions);
  const hosts = useStore(s => s.hosts);
  const showToast = useStore(s => s.showToast);
  const appearance = useAppearance();
  const { background, foreground } = terminalColors(appearance);
  const presets = useMemo(() => builtins(appearance.palette === "light"), [appearance.palette]);
  const [index, select] = useState(rules.length ? 0 : -1);
  const [draft, edit] = useState(rules[0] ?? presets[0]);
  const [text, test] = useState(sample);
  const [editingText, setEditingText] = useState(false);
  const [error, report] = useState("");
  const [warning, warn] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const invalid = useMemo(() => patternError(draft), [draft]);
  const preview = useMemo(() => invalid ? [] : [draft], [draft, invalid]);
  const lines = useMemo(() => text.split("\n"), [text]);
  const hits = useMatches(preview, lines, warn);
  const scopes = [
    { value: "global", label: "Global" },
    ...hosts.map(h => ({ value: "host:" + h.id, label: "Host · " + h.name })),
    ...tabs.map((tab, i) => {
      const ids = leaves(tab);
      const names = ids.map(id => sessions.find(s => s.id === id)).map(s => s && sessionTitle(sessions, s));
      return { value: "tab:" + (ids.find(id => draft.scope === "tab:" + id) ?? ids[0]), label: "Tab " + (i + 1) + " · " + names.join(" + ") };
    }),
  ];
  function scopeLabel(scope: string) {
    if (scope.startsWith("tab:")) {
      const tab = tabs.findIndex(t => leaves(t).includes(scope.slice(4)));
      if (tab >= 0) return scopes[1 + hosts.length + tab].label;
    }
    return scopes.find(o => o.value === scope)?.label || (scope.startsWith("tab:") ? "Open tab" : "Unavailable host");
  }
  function choose(i: number, rule = rules[i] ?? presets[0]) {
    report(""); warn(""); select(i); edit(rule);
  }
  function update(values: Partial<Rule>) {
    report(""); warn(""); edit({ ...draft, ...values });
  }
  function save(next: Rule[], i: number) {
    try { saveHighlights(next); choose(i, next[i] ?? presets[0]); }
    catch (e) { report(errorMessage(e)); }
  }
  function move(to: number) {
    const next = rules.slice();
    next.splice(to, 0, ...next.splice(index, 1));
    save(next, to);
  }
  async function load(file: File) {
    try {
      if (file.size > 65536) throw Error("Choose a JSON file up to 64 KiB.");
      const imported = parseRules(await file.text());
      if (!imported.length) throw Error("The file contains no rules.");
      const current = useHighlights.getState().rules;
      save([...current, ...imported], current.length);
    } catch (e) { report(e instanceof SyntaxError ? "Invalid JSON file." : errorMessage(e)); }
  }
  async function download() {
    report("");
    try {
      if (await invoke<boolean>("export_highlights", { rules: persistent(rules) })) showToast("Highlights exported");
    } catch (e) { report(errorMessage(e)); }
  }
  const style = draft.style;
  const count = hits.reduce((total, line) => total + line.length, 0);
  const limited = lines.length > maxLines || lines.some(line => line.length > maxLength);
  return <div className="highlights">
    <div className="hl-head">
      <div>
        <h3>Output rules</h3>
        <p>Highlight matches in the terminal, Live Tail and logs.</p>
      </div>
      <input hidden type="file" accept=".json,application/json" ref={input} onChange={e => {
        const file = e.target.files?.[0]; e.target.value = ""; if (file) void load(file);
      }}/>
      <AppButton quiet className="hl-tool" onClick={() => input.current?.click()}><FileUp size={15}/> Import JSON</AppButton>
      <AppButton quiet className="hl-tool" disabled={!persistent(rules).length} onClick={download}><FileDown size={15}/> Export JSON</AppButton>
    </div>
    <div className="hl-layout">
      <div className="hl-list">
        <AppButton className="btn-mini" onClick={() => choose(-1, { ...presets[0], name: "", pattern: "", style: { color: "#398de1", bold: false, underline: false } })}><Plus size={14}/> New rule</AppButton>
        <FormSelect label="Add from preset" hideLabel placeholder="Add from preset…" value={null}
          options={presets.map(r => ({ value: r.name, label: r.name }))}
          onChange={name => choose(-1, presets.find(r => r.name === name))}/>
        <h4>Saved rules</h4>
        {!rules.length && <p>Choose a preset or create a rule, then select Add rule.</p>}
        {rules.length > 1 && <p>Earlier rules take priority.</p>}
        <div className="hl-saved">
          {rules.map((rule, i) => <div key={i} className="hl-row" data-current={index === i}>
            <input type="checkbox" aria-label={"Enable " + rule.name} checked={rule.enabled}
              onChange={() => save(rules.map((r, n) => i === n ? { ...r, enabled: !r.enabled } : r), i)}/>
            <button aria-current={index === i || undefined} onClick={() => choose(i)}><strong>{rule.name}</strong><small>{scopeLabel(rule.scope)}</small></button>
          </div>)}
        </div>
      </div>
      <div className="hl-form">
        <div className="hl-fields">
          <label>Rule name<input type="text" value={draft.name} maxLength={48} onChange={e => update({ name: e.target.value })}/></label>
          <FormSelect label="Scope" value={draft.scope} options={scopes} onChange={scope => update({ scope })}/>
        </div>
        {draft.scope.startsWith("tab:") && <small>Tab rules expire when the tab closes and aren’t exported.</small>}
        <div className="hl-expression">
          <div className="hl-options">
            <label htmlFor="highlight-pattern">Regular expression</label>
            {(["i", "u"] as const).map(flag => <label key={flag}><input type="checkbox" checked={draft.flags.includes(flag)}
              onChange={e => update({ flags: e.target.checked ? (draft.flags + flag).split("").sort().join("") : draft.flags.replace(flag, "") })}/>
              {flag === "i" ? "Ignore case" : "Unicode"}</label>)}
          </div>
          <input id="highlight-pattern" type="text" spellCheck={false} className="hl-pattern" value={draft.pattern} maxLength={256}
            placeholder="Enter a pattern" onChange={e => update({ pattern: e.target.value })}/>
        </div>
        <div className="hl-options hl-style" role="group" aria-label="Highlight style">
          {(["color", "backgroundColor"] as const).map(key => {
            const name = key === "color" ? "Foreground" : "Background";
            const value = style[key] ?? (key === "color" ? "#439bfa" : "#463377");
            return <div key={key}><label><input type="checkbox" checked={!!style[key]}
              onChange={e => update({ style: { ...style, [key]: e.target.checked ? value : undefined } })}/>{name}</label>
              <input type="color" aria-label={name + " color"} value={value} onChange={e => update({ style: { ...style, [key]: e.target.value } })}/></div>;
          })}
          {(["bold", "underline"] as const).map(key => <label key={key}><input type="checkbox" checked={style[key]}
            onChange={() => update({ style: { ...style, [key]: !style[key] } })}/>{key === "bold" ? "Bold" : "Underline"}</label>)}
        </div>
        <div className="hl-preview">
          <div className="hl-options">
            <h4>Preview</h4>
            <small>{hits.length > 0 && !warning && (count === 1 ? "1 match" : count + " matches")}</small>
            <AppButton quiet className="hl-tool" aria-expanded={editingText} onClick={() => setEditingText(!editingText)}>
              <Pencil size={13}/>{editingText ? "Hide test text" : "Edit test text"}
            </AppButton>
          </div>
          {editingText && <textarea aria-label="Test text" rows={3} spellCheck={false} maxLength={8192}
            value={text} onChange={e => test(e.target.value)}/>}
          <pre aria-label="Highlight preview" style={{ background, color: foreground }}>{lines.slice(0, maxLines).map((line, i) =>
            <div key={i}>{highlighted(line, preview, hits[i]) || " "}</div>)}</pre>
          {limited && <small>Preview checks the first {maxLines} lines and skips lines over 4,096 characters.</small>}
        </div>
        {(invalid || warning || error) && <div role="alert">{error || invalid || warning}</div>}
        <div className="hl-actions">
          {index >= 0 && <>
            <AppButton className="btn-mini" title="Move rule up" disabled={!index} onClick={() => move(index - 1)}><ArrowUp size={15}/></AppButton>
            <AppButton className="btn-mini" title="Move rule down" disabled={index === rules.length - 1} onClick={() => move(index + 1)}><ArrowDown size={15}/></AppButton>
            <AppButton className="btn-mini danger" title="Delete rule" onClick={() => save(rules.filter((_, i) => i !== index), Math.min(index, rules.length - 2))}><Trash2 size={15}/></AppButton>
          </>}
          <AppButton className="btn-mini primary" disabled={!!invalid || !!warning || !draft.name.trim() || !Object.values(style).some(Boolean)}
            onClick={() => index < 0 ? save([...rules, draft], rules.length) : save(rules.map((r, i) => i === index ? draft : r), index)}>
            {index < 0 ? "Add rule" : "Save rule"}
          </AppButton>
        </div>
      </div>
    </div>
  </div>;
}
