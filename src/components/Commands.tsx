import Operations from "./Operations";
import FolderSync from "./FolderSync";
import { useEffect, useRef, useState } from "react";
import {
  Activity, ArrowDownUp, CodeXml, Columns2, File, FileCode, Folder, LayoutGrid,
  PanelLeft, Plus, Rows2, Search, Server, Settings, SquareTerminal, type LucideIcon,
} from "lucide-react";
import { useStore } from "../store";
import { isMac, sessionTitle, terminals } from "../util";
import { leaves } from "../layout";
import { InsertSnippet, SnippetForm, WorkspaceForm, workspaceSummary } from "./Library";

type Actions = { settings: () => void; config: () => void };
type Item = { name: string; hint: string; icon: LucideIcon; run: () => void };
const shortcut = isMac() ? "⌘" : "Ctrl ⇧ ";

export function findTerminal() {
  useStore.setState({ finding: true, view: "terminal", tool: null });
  document.querySelector<HTMLInputElement>(".term-find input")?.select();
}

export function useShortcuts() {
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.altKey || event.isComposing || !(isMac() ? event.metaKey : event.ctrlKey && event.shiftKey)) return;
      const state = useStore.getState();
      const key = event.key.toLowerCase();
      if (document.querySelector(".modal-mask") || !["k","f","d","j"].includes(key)) return;
      if (!state.activeId && key !== "k") return;
      if (key === "d" && (!isMac() || (event.target as Element)?.closest(".files-card"))) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === "j" && !event.repeat) {
        const current = state.sessions.find(s => s.id === state.activeId);
        state.setFilesMode(isMac() && event.shiftKey ? "tab" :
          state.view === "sftp" || (current?.fileMode ?? "dock") === "dock" ? "hidden" : "dock");
      }
      if (key === "k") state.openTool({ kind: "palette" });
      if (key === "f") findTerminal();
      if (key === "d" && !event.repeat) state.splitPane(event.shiftKey ? "down" : "right");
    };
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
}

function Palette({ settings, config, initial }: Actions & { initial?: string }) {
  const { activeId, hosts, sessions, files, snippets, workspaces, openTool, openDialog,
    connect, restore, setActive, view, setView, splitPane, toggleSidebar, tabs, detachPane } = useStore();
  const [query, setQuery] = useState(initial ?? "");
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const items: Item[] = [];
  const add = (name: string, hint: string, icon: LucideIcon, run: () => void) => items.push({ name, hint, icon, run });
  const show = (sideMode: "monitor" | "hosts" | "snippets" | "workspaces") =>
    useStore.setState({ sideMode, sidebar: true, view: "terminal" });
  const active = sessions.find(s => s.id === activeId);
  if (activeId && active) {
    add("Find in Terminal", shortcut + "F", Search, findTerminal);
    add("Split Right", isMac() ? "⌘D" : "New pane", Columns2, () => splitPane("right"));
    add("Split Down", isMac() ? "⇧⌘D" : "New pane", Rows2, () => splitPane("down"));
    if (tabs.some(t => typeof t !== "string" && leaves(t).includes(activeId))) {
      add("Move Pane to New Tab", "Detach", SquareTerminal, () => detachPane(activeId));
    }
    add("Save Workspace", "Current layout", LayoutGrid, () => openTool({ kind: "workspace" }));
    add("New Snippet", "Save a command", CodeXml, () => openTool({ kind: "snippet" }));
    for (const s of snippets) add(s.name, "Snippet · " + (s.folder || "Insert"), CodeXml,
      () => openTool({ kind: "insert", snippet: s, sid: activeId }));
    add("New Terminal", active.title, Plus, () => connect(active.hostId, undefined, { reuse: false }));
    add("Split Right · Local Terminal", "This computer", Columns2, () => splitPane("right","@local"));
    if (!active.local) {
    if (active.connected) {
      for (const page of ["Tunnels","Docker","Services","Alerts"] as const) {
        add(page, "Server Tools · " + ({ Tunnels:"Port forwarding SOCKS5", Docker:"Containers", Services:"systemd", Alerts:"Resource thresholds" })[page],
          Server, () => openTool({kind:"operations",sid:activeId,page}));
      }
    }
    add("Dock SFTP Below Terminal", shortcut + "J", Folder, () => useStore.getState().setFilesMode("dock"));
    add("Open in SFTP Tab", isMac() ? "⇧⌘J" : "View", Folder, () => useStore.getState().setFilesMode("tab"));
    add("Hide SFTP", "View", Folder, () => useStore.getState().setFilesMode("hidden"));
    for (const [action, name] of [["actions","File Actions"],["hidden","Toggle Hidden Files"]]) {
      add(name, "SFTP", Folder, () => {
        useStore.getState().setFilesMode(active.fileMode === "tab" ? "tab" : "dock");
        requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("file-command", {detail: action})));
      });
    }
    }
    add("Toggle Sidebar", "View", PanelLeft, toggleSidebar);
    add("Show Hosts", "Sidebar", Server, () => show("hosts"));
    add("Show Snippets", "Sidebar", CodeXml, () => show("snippets"));
    add("Show Workspaces", "Sidebar", LayoutGrid, () => show("workspaces"));
    add("Show Monitor", "Sidebar", Activity, () => show("monitor"));
    if (!active.local) add(view === "monitor" ? "Back to Terminal" : "Open Full Monitor", "View", Activity,
      () => setView(view === "monitor" ? "terminal" : "monitor"));
  }
  add("Local Terminal", "This computer", SquareTerminal, () => connect("@local",undefined,{reuse:false}));
  add("Folder Sync", "Settings and host metadata", Folder, () => openTool({kind:"sync"}));
  add("New Connection", "SSH", Plus, () => openDialog({ mode: "new", host: null }));
  add("Settings", "Appearance and connections", Settings, settings);
  add("Edit SSH Config", "~/.ssh/config", FileCode, config);
  add("Transfers", "Uploads and downloads", ArrowDownUp, () => document.querySelector<HTMLButtonElement>(".tb-tx-btn")?.click());
  for (const w of workspaces) add(w.name, "Workspace · " + workspaceSummary(w), LayoutGrid, () => restore(w));
  for (const s of sessions) add(sessionTitle(sessions, s), "Switch terminal", SquareTerminal, () => setActive(s.id));
  for (const h of hosts) {
    add(h.name, `Host · ${h.group} · ${h.username}@${h.host}`, Server, () => connect(h.id));
    if (activeId) {
      add("Split Right · " + h.name, "Host · " + h.host, Columns2, () => splitPane("right", h.id));
      add("Split Down · " + h.name, "Host · " + h.host, Rows2, () => splitPane("down", h.id));
    }
  }
  if (activeId && active?.connected) {
    const fs = files[activeId];
    for (const f of fs?.entries ?? []) {
      add(f.name, f.is_dir ? "Open folder" : "Reveal file", f.is_dir ? Folder : File, () => {
        useStore.getState().setFilesMode(active.fileMode === "tab" ? "tab" : "dock");
        if (f.is_dir) void useStore.getState().listFiles(activeId, f.path);
        else useStore.setState({ reveal: f.path });
      });
    }
  }
  const words = query.toLowerCase().trim().split(/\s+/);
  const results = items.filter(i => words.every(w => (i.name + " " + i.hint).toLowerCase().includes(w))).slice(0, 100);
  const selected = Math.max(0, Math.min(results.length - 1, index));
  useEffect(() => {
    list.current?.children[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected, query]);
  const choose = (item: Item) => {
    openTool(null);
    item.run();
  };
  return <div className="modal palette" role="dialog" aria-label="Command palette">
    <label><Search size={19} /><input autoFocus aria-label="Search commands" placeholder="Search hosts, commands, files and settings"
      value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter" && results[selected]) { e.preventDefault(); choose(results[selected]); }
        if (results.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          setIndex((selected + (e.key === "ArrowUp" ? -1 : 1) + results.length) % results.length);
        }
      }} /><kbd>esc</kbd></label>
    <div ref={list} role="listbox">
      {!results.length && <p>No matching commands or files</p>}
      {results.map(({ name, hint, icon: Icon }, i) => <button key={i} role="option" aria-selected={selected === i}
        onClick={() => choose(results[i])}><Icon size={16} /><span>{name}</span><small>{hint}</small></button>)}
    </div>
  </div>;
}

export function Commands(props: Actions) {
  const { tool, openTool } = useStore();
  useEffect(() => {
    if (!tool) return;
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") openTool(null); };
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
      requestAnimationFrame(() => {
        const id = useStore.getState().activeId;
        if (id && !document.querySelector(".modal-mask, .term-find, .tx-menu")) terminals.get(id)?.term.focus();
      });
    };
  }, [tool, openTool]);
  if (!tool) return null;
  return <div className="modal-mask tools" onMouseDown={e => { if (e.target === e.currentTarget) openTool(null); }}>
    {tool.kind === "operations" && <Operations {...tool} />}
    {tool.kind === "sync" && <FolderSync />}
    {tool.kind === "palette" && <Palette {...props} initial={tool.query} />}
    {tool.kind === "snippet" && <SnippetForm edit={tool.edit} />}
    {tool.kind === "insert" && <InsertSnippet {...tool} />}
    {tool.kind === "workspace" && <WorkspaceForm edit={tool.edit} />}
  </div>;
}
