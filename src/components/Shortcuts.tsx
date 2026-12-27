import { useState, type KeyboardEvent } from "react";
import { RotateCcw, Search, X } from "lucide-react";
import { AppButton } from "./AppButton";
import { GlassButton } from "./liquid-glass/glass-button";
import {
  actions, keyCombination, keysFor, saveShortcut, shortcutLabel,
  shortcuts, useShortcutsStore, type Shortcut,
} from "../shortcuts";
import "./shortcuts.css";

const groups = { app: "App", terminal: "Terminal", files: "File browser", editor: "File editor" };

export default function Shortcuts() {
  const bindings = useShortcutsStore();
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<Shortcut>();
  const [error, setError] = useState<{ id?: Shortcut; message: string }>();

  const save = (id?: Shortcut, key?: string) => {
    const message = saveShortcut(id, key);
    setError(message ? { id, message } : undefined);
    if (!message) setRecording(undefined);
  };

  const record = (e: KeyboardEvent<HTMLButtonElement>, id: Shortcut) => {
    if (recording !== id || e.key === "Tab") return;
    e.stopPropagation();
    e.preventDefault();
    if (e.repeat || e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      setRecording(undefined);
      setError(undefined);
      return;
    }
    const key = keyCombination(e.nativeEvent);
    if (key) save(id, key === "Backspace" || key === "Delete" ? "" : key);
  };

  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = actions.filter(id => {
    const { name, scope } = shortcuts[id];
    const keys = keysFor(id, bindings).flatMap(k => [k, shortcutLabel(k),
      k.replace("Meta", "Cmd"), k.replace("Meta", "Command").replace("Ctrl", "Control").replace("Alt", "Option")]);
    const text = [name, groups[scope], ...keys, ...keys.map(key => key.replace("Plus", "+"))]
      .join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });

  return <section className="shortcut-settings" aria-label="Keyboard shortcuts">
    <div className="shortcut-tools glass-ui">
      <label>
        <Search size={17} />
        <input aria-label="Search shortcuts" placeholder="Search shortcuts" value={query}
          onChange={e => { setQuery(e.target.value); setError(undefined); }} />
        {query && <AppButton quiet aria-label="Clear shortcut search" onClick={() => setQuery("")}><X size={15} /></AppButton>}
      </label>
      <GlassButton onClick={() => save()}
        disabled={!actions.some(id => bindings[id] !== shortcuts[id].key)}>
        Reset all
      </GlassButton>
    </div>
    <p>Select a shortcut and press the new keys. Use Backspace to clear or Esc to cancel.</p>
    {error && !error.id && <p role="alert">{error.message}</p>}
    {!matches.length && <p role="status">No matching shortcuts</p>}
    {Object.entries(groups).map(([scope, label]) => {
      const rows = matches.filter(id => shortcuts[id].scope === scope);
      return rows.length > 0 && <div className="shortcut-group" key={scope}>
        <h3>{label}</h3>
        {rows.map(id => {
          const { name, key } = shortcuts[id];
          const editing = recording === id;
          const aliases = keysFor(id, bindings).slice(1).map(shortcutLabel).join(", ");
          return <div key={id} className="shortcut-row">
            <div>{name}{aliases && <small>Also {aliases}</small>}</div>
            <AppButton quiet className="shortcut-record" aria-label={"Change " + name} aria-pressed={editing}
              onClick={e => {
                e.currentTarget.focus();
                setRecording(editing ? undefined : id);
                setError(undefined);
              }}
              onBlur={() => { if (editing) { setRecording(undefined); setError(undefined); } }}
              onKeyDown={e => record(e, id)}>
              {editing ? "Press keys…" : shortcutLabel(bindings[id]) || "Unassigned"}
            </AppButton>
            <AppButton quiet className="shortcut-reset" aria-label={"Reset " + name}
              title={"Reset to default (" + shortcutLabel(key) + ")"}
              disabled={bindings[id] === key} onClick={() => save(id)}><RotateCcw size={16} /></AppButton>
            {error?.id === id && <p role="alert">{error.message}</p>}
          </div>;
        })}
      </div>;
    })}
  </section>;
}
