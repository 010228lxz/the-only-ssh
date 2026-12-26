import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ArrowDown, Folder, LayoutGrid, Search, Server, SquareTerminal, X, type LucideIcon } from "lucide-react";
import { followRim } from "../liquid";
import { usePresence } from "./Popover";

const layers = { Hosts: Server, Commands: SquareTerminal, Files: Folder, Library: LayoutGrid };
export type Layer = keyof typeof layers;
export type SearchItem = {
  name: string;
  hint: string;
  icon: LucideIcon;
  run: () => void;
  layer: Layer;
};

const normalize = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

function matches(items: SearchItem[], query: string, layer?: Layer) {
  const term = normalize(query.trim());
  const words = term.split(/\s+/);
  const ranked: SearchItem[][] = [[], [], [], [], []];
  for (const item of items) {
    if (layer && item.layer !== layer) continue;
    if (!term) {
      ranked[0].push(item);
      if (ranked[0].length >= 100) break;
      continue;
    }
    const name = normalize(item.name);
    const score = name === term ? 0 : name.startsWith(term) ? 1 : name.includes(" " + term) ? 2 :
      words.every(word => name.includes(word)) ? 3 : 4;
    if (score === 4) {
      const text = name + " " + normalize(item.hint);
      if (!words.every(word => text.includes(word))) continue;
    }
    if (ranked[score].length < 100) ranked[score].push(item);
  }
  return ranked.flat().slice(0, 100);
}

interface Props {
  items: SearchItem[];
  initial?: string;
  dismiss: () => void;
}

export default function GlassSearch({ items, initial = "", dismiss }: Props) {
  const [query, setQuery] = useState(initial);
  const [index, setIndex] = useState(0);
  const [layer, setLayer] = useState<Layer>();
  const [browse, setBrowse] = useState(false);
  const [showLayers, setShowLayers] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const pointerSelection = useRef(false);
  const open = !!(layer || query || browse);
  const present = usePresence(open);
  const lastResults = useRef<SearchItem[]>([]);
  const available = (Object.keys(layers) as Layer[]).filter(l => l === layer || items.some(i => i.layer === l));
  // Keep the list at its previous height during the closing animation.
  const results = open ? matches(items, query, layer) : present ? lastResults.current : [];
  useEffect(() => { lastResults.current = results; }, [results]);
  const selected = Math.min(index, results.length - 1);
  const result = open ? results[selected] : undefined;
  const completion = query && result?.name.toLowerCase().startsWith(query.toLowerCase()) ?
    result.name.slice(query.length) : "";

  useEffect(() => {
    if (open) {
      setShowLayers(false);
      return;
    }
    const delay = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1200;
    const timer = window.setTimeout(() => setShowLayers(true), delay);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (open && !pointerSelection.current) list.current?.children[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected, query, layer, open]);

  useEffect(() => {
    const count = results.length;
    const timer = window.setTimeout(() =>
      setAnnouncement(open ? count + (count === 1 ? " result" : " results") : ""), 200);
    return () => clearTimeout(timer);
  }, [query, results.length, open, layer]);

  function search(text: string) {
    pointerSelection.current = false;
    setQuery(text);
    setIndex(0);
    setBrowse(false);
  }

  function filter(next?: Layer) {
    pointerSelection.current = false;
    setLayer(next === layer ? undefined : next);
    setBrowse(false);
    setIndex(0);
    field.current?.focus();
  }

  function clear() {
    pointerSelection.current = false;
    setIndex(0);
    if (query) search("");
    else if (layer) filter();
    else if (browse) setBrowse(false);
    else return dismiss();
    field.current?.focus();
  }

  function choose(item: SearchItem) {
    dismiss();
    item.run();
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    const input = e.currentTarget;
    if (e.key === "Escape") {
      e.stopPropagation();
      clear();
    } else if (e.key === "Backspace" && !query && layer) {
      filter();
    } else if (e.key === "Enter") {
      if (result) choose(result);
      else if (!open) setBrowse(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      pointerSelection.current = false;
      if (!open) { setBrowse(true); setIndex(0); }
      else setIndex(Math.max(0, Math.min(selected + (e.key === "ArrowUp" ? -1 : 1), results.length - 1)));
    } else if (result && completion && !e.shiftKey && (e.key === "Tab" || e.key === "ArrowRight") &&
        input.selectionStart === query.length && input.selectionEnd === query.length) {
      search(result.name);
    } else return;
    e.preventDefault();
  }

  const droplets = !open && showLayers;
  return <div role="dialog" aria-label="Command palette" aria-modal="true"
    className="palette" style={{"--spread": (available.length * 66) + "px"} as CSSProperties} data-open={open} data-droplets={droplets}>
    <div className="liquid-surface search-surface" onPointerMove={followRim}>
      <div className="search-head">
        <Search size={21} />
        {layer && <button className="search-scope" aria-label={"Remove " + layer + " filter"}
          onClick={() => filter()}>{layer}<X size={13} /></button>}
        <div className="search-entry">
          <input ref={field} autoFocus spellCheck={false} autoComplete="off" role="combobox"
            aria-label="Search commands" aria-expanded={open} aria-autocomplete="both"
            aria-controls={open ? "search-results" : undefined}
            aria-activedescendant={result ? "search-item-" + selected : undefined}
            placeholder={layer ? "Search " + layer.toLowerCase() : "Search"}
            value={query} onChange={e => search(e.target.value)} onKeyDown={onKey} />
          {completion && <span aria-hidden="true"><i>{query}</i>{completion}</span>}
        </div>
        {open ? <button className="search-round" onClick={clear} aria-label={query ? "Clear search" : "Clear filter"}>
          <X size={17} /></button> :
          <button className="search-round" title="Browse all" aria-label="Browse all" onClick={() => {
            setBrowse(true); setIndex(0); field.current?.focus();
          }}><ArrowDown size={17} /></button>}
      </div>
      <div className="search-body" aria-hidden={!open} ref={node => node?.toggleAttribute("inert", !open)}>
        <div>
          {present && <>
            <div className="search-chips" role="group" aria-label="Search filters">
              {available.map(l => {
                const Icon = layers[l];
                return <button key={l} aria-pressed={layer === l} onClick={() => filter(l)}>
                  <Icon size={15} />{l}</button>;
              })}
            </div>
            <div ref={list} id="search-results" role="listbox" aria-label="Results">
              {results.map((item, i) =>
                <div id={"search-item-" + i} key={i} role="option" aria-selected={selected === i}
                  onMouseMove={() => { pointerSelection.current = true; setIndex(i); }}
                  onMouseDown={e => e.preventDefault()} onClick={() => choose(item)}>
                  <item.icon size={19} />
                  <div><span>{item.name}</span>{item.hint && <small>{item.hint}</small>}</div>
                  <small>{item.layer}</small>
                </div>)}
            </div>
            {!results.length && <p>No matching {layer?.toLowerCase() || "results"}</p>}
          </>}
        </div>
      </div>
    </div>
    <div className="search-drops" aria-hidden={!droplets}>
      {available.map((l, i) => {
        const Icon = layers[l];
        return <button key={l} className="liquid-surface" style={{"--order":i} as CSSProperties}
          disabled={!droplets} title={l} aria-label={l} onClick={() => filter(l)}><Icon size={21} /></button>;
      })}
    </div>
    <span className="search-announce" role="status">{announcement}</span>
  </div>;
}
