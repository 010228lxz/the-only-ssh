import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Folder, LayoutGrid, Server, SquareTerminal, type LucideIcon } from "lucide-react";
import { followGlass } from "./liquid-glass/glass-layer";
import { GlassSearch, type GlassSearchItem, type GlassSearchLayer } from "./liquid-glass/glass-search";
import { getSearchOrigin } from "./openSearch";
import "./SearchPalette.css";

const icons = { Commands: SquareTerminal, Hosts: Server, Files: Folder, Library: LayoutGrid };
export type Layer = keyof typeof icons;
export type SearchItem = {
  name: string;
  hint: string;
  icon: LucideIcon;
  run: () => void;
  layer: Layer;
};

interface Props {
  items: SearchItem[];
  initial?: string;
  remote?: (query:string) => void;
  dismiss: () => void;
}

const normalize = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

function searchLayers(items: SearchItem[], query: string) {
  const layers = new Map<Layer, GlassSearchLayer & { items: GlassSearchItem[] }>();
  const words = normalize(query.trim()).split(/\s+/);
  for (const name of Object.keys(icons) as Layer[]) {
    const Icon = icons[name];
    layers.set(name, { value: name, label: name, icon: <Icon />, items: [] });
  }
  items.forEach(({ name, hint, icon: Icon, layer }, index) => {
    const keywords = [hint];
    // Keep multi-word host commands like "edit build" discoverable even
    // when the words span a label, a username and an address.
    if (words.length > 1) {
      const text = normalize(name + " " + hint);
      if (words.every(word => text.includes(word))) keywords.push(query.trim());
    }
    layers.get(layer)!.items.push({
      value: String(index), label: name, description: hint, icon: <Icon />, keywords,
    });
  });
  return [...layers.values()].filter(layer => layer.items.length);
}

// GlassSearch owns its input. Send prefilled text through the same input event
// as typing so the SDK also updates the selection and the result list.
function prefill(input: HTMLInputElement, text: string, select = false) {
  input.setRangeText(text, 0, input.value.length, select ? "select" : "end");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export default function SearchPalette({ items, initial = "", dismiss, remote }: Props) {
  const dialog = useRef<HTMLDivElement>(null);
  const [origin] = useState(getSearchOrigin);
  const [query, setQuery] = useState(initial);
  const [layer, setLayer] = useState<string | null>(null);
  const layers = useMemo(() => searchLayers(items, query), [items, query]);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || !origin) return;
    const { button, rect } = origin;
    const target = node.getBoundingClientRect();
    const dx = rect.left + rect.width / 2 - target.left - target.width / 2;
    const dy = rect.top + rect.height / 2 - target.top - target.height / 2;
    // Move the live input. Width keeps the lens and text at their natural
    // proportions as the glass gathers, stretches out and settles.
    const frame = (distance: number, width: number, height: number, offset: number) => ({
      offset, width: width + "px",
      transform: `translate3d(${dx * distance}px, ${dy * distance}px, 0) scaleY(${height})`,
    });
    const duration = 480;
    const flight = node.animate([
      frame(1, rect.width, rect.height / target.height, 0),
      frame(.77, Math.max(target.height, rect.width * .72), 1.12, .23),
      frame(.09, target.width * .82, 1.04, .78),
      frame(0, target.width, 1, 1),
    ], { id: "search-flight", duration, easing: "cubic-bezier(.35,0,.18,1)" });
    const reveal = button.animate([{ opacity: 0 }, { opacity: 0, offset: .55 }, { opacity: 1 }], { duration });
    followGlass(node);
    const finish = () => {
      flight.cancel();
      reveal.cancel();
    };
    node.addEventListener("input", finish, { once: true });
    return () => {
      node.removeEventListener("input", finish);
      finish();
    };
  }, [origin]);

  useEffect(() => {
    const field = dialog.current?.querySelector("input");
    if (!field) return;
    field.focus({ preventScroll: true });
    if (initial && !field.value) prefill(field, initial);
  }, [initial]);

  function browse(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
    if (!event.target.value && !layer && ["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      // A whitespace query lists everything. Select it so typing replaces it.
      prefill(event.target, " ", true);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      // Keep the terminal palette's selection at the ends instead of
      // wrapping to an unrelated action that could open an SSH session.
      const rows = event.currentTarget.querySelectorAll('[role="option"]');
      const edge = rows[event.key === "ArrowUp" ? 0 : rows.length - 1];
      if (edge?.hasAttribute("data-highlighted")) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  }

  return <div ref={dialog} role="dialog" aria-label="Command palette" aria-modal="true"
    className="palette" data-from-search={origin ? "" : undefined} onKeyDownCapture={browse}>
    <GlassSearch
      label="Search commands"
      placeholder="Search"
      className="ssh-search"
      layers={layers}
      arrive={!origin}
      limit={100}
      empty={"No matching " + (layer?.toLowerCase() ?? "results")}
      onLayerChange={setLayer}
      onQueryChange={value => {
        if (remote && value.startsWith("/")) remote(value.slice(1));
        else setQuery(value);
      }}
      onAction={item => {
        const action = items[Number(item.value)];
        if (!action) return;
        dismiss();
        action.run();
      }}
    />
  </div>;
}
