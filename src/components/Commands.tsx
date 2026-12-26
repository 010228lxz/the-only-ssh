import Operations from "./Operations";
import Broadcast from "./Broadcast";
import { away, dockTab, floatTab, findInWindow } from "../floating";
import FolderSync from "./FolderSync";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Activity, ArrowDownUp, CodeXml, Columns2, File, FileCode, Folder, LayoutGrid, Radio,
  PanelLeft, Plus, Rows2, Search, Server, Settings, SquareTerminal, Type, type LucideIcon,
} from "lucide-react";
import { useStore } from "../store";
import { isMac, sessionTitle, terminals } from "../util";
import { leaves } from "../layout";
import { actionFor, shortcutLabel, useShortcutLabel, useShortcutsStore } from "../shortcuts";
import { adjustFontSize } from "../theme";
import { InsertSnippet, SnippetForm, WorkspaceForm, workspaceSummary } from "./Library";

type Actions = { settings: () => void; config: () => void };
type Item = { name: string; hint: string; icon: LucideIcon; run: () => void };

export function findTerminal() {
  const sid = useStore.getState().activeId;
  if (sid && away(sid)) return findInWindow(sid);
  useStore.setState({ finding: true, view: "terminal", tool: null });
  document.querySelector<HTMLInputElement>(".term-find input")?.select();
}

export function useShortcuts() {
  const increase = useShortcutLabel("fontIncrease");
  const decrease = useShortcutLabel("fontDecrease");
  const reset = useShortcutLabel("fontReset");
  useEffect(() => {
    if (!isMac()) return;
    void invoke("set_font_menu_shortcuts", { shortcuts: [increase, decrease, reset] })
      .catch(() => useStore.getState().showToast("Could not update the View menu shortcuts"));
  }, [increase, decrease, reset]);

  useEffect(() => {
    if (!isMac()) return;
    const subscription = listen<number>("terminal:font-size", ({ payload }) => {
      if (payload === -1 || payload === 0 || payload === 1) adjustFontSize(payload);
    });
    return () => { void subscription.then(unlisten => unlisten()); };
  }, []);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const inFiles = event.target instanceof Element && event.target.closest(".files-card");
      const action = actionFor(event, "app") ?? (!inFiles && actionFor(event, "terminal"));
      // The terminal handles clipboard commands itself, only while focused.
      if (!action || action === "copy" || action === "paste" || document.querySelector(".modal-mask")) return;
      const state = useStore.getState();
      if (!state.activeId && action !== "palette" && !action.startsWith("font")) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === "fontIncrease") return adjustFontSize(1);
      if (action === "fontDecrease") return adjustFontSize(-1);
      if (action === "fontReset") return adjustFontSize(0);
      if (event.repeat) return;
      if (action === "toggleSftp") {
        const current = state.sessions.find(s => s.id === state.activeId);
        state.setFilesMode(state.view === "sftp" || (current?.fileMode ?? "dock") === "dock" ? "hidden" : "dock");
      }
      if (action === "sftpTab") state.setFilesMode("tab");
      if (action === "palette") state.openTool({ kind: "palette" });
      if (action === "find") findTerminal();
      if (action === "splitRight") state.splitPane("right");
      if (action === "splitDown") state.splitPane("down");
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
  const bindings = useShortcutsStore();
  const items: Item[] = [];
  const add = (name: string, hint: string, icon: LucideIcon, run: () => void) => items.push({ name, hint, icon, run });
  const show = (sideMode: "monitor" | "hosts" | "snippets" | "workspaces") =>
    useStore.setState({ sideMode, sidebar: true, view: "terminal" });
  const active = sessions.find(s => s.id === activeId);
  if (activeId && active) {
    add("Find in Terminal", shortcutLabel(bindings.find), Search, findTerminal);
    if (sessions.some(s => s.connected && !s.local)) {
      add("Broadcast Command", "Multiple SSH terminals", Radio, () => openTool({ kind: "broadcast" }));
    }
    if (away(activeId)) add("Return Tab to Main Window", active.title, SquareTerminal, () => dockTab(activeId));
    else add("Move Tab to New Window", active.title, SquareTerminal, () => void floatTab(activeId));
    add("Split Right", shortcutLabel(bindings.splitRight), Columns2, () => splitPane("right"));
    add("Split Down", shortcutLabel(bindings.splitDown), Rows2, () => splitPane("down"));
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
    const dockShown = view === "sftp" || (active.fileMode ?? "dock") === "dock";
    const toggle = shortcutLabel(bindings.toggleSftp);
    add("Dock SFTP Below Terminal", dockShown ? "View" : toggle, Folder, () => useStore.getState().setFilesMode("dock"));
    add("Open in SFTP Tab", shortcutLabel(bindings.sftpTab), Folder, () => useStore.getState().setFilesMode("tab"));
    add("Hide SFTP", dockShown ? toggle : "View", Folder, () => useStore.getState().setFilesMode("hidden"));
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
  add("Increase Font Size", shortcutLabel(bindings.fontIncrease), Type, () => adjustFontSize(1));
  add("Decrease Font Size", shortcutLabel(bindings.fontDecrease), Type, () => adjustFontSize(-1));
  add("Restore Default Font Size", shortcutLabel(bindings.fontReset), Type, () => adjustFontSize(0));
  add("Folder Sync", "Settings and host metadata", Folder, () => openTool({kind:"sync"}));
  add("New Connection", "SSH", Plus, () => openDialog({ mode: "new", host: null }));
  add("Settings", "Appearance, shortcuts and connections", Settings, settings);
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
    {tool.kind === "broadcast" && <Broadcast />}
    {tool.kind === "sync" && <FolderSync />}
    {tool.kind === "palette" && <Palette {...props} initial={tool.query} />}
    {tool.kind === "snippet" && <SnippetForm edit={tool.edit} />}
    {tool.kind === "insert" && <InsertSnippet {...tool} />}
    {tool.kind === "workspace" && <WorkspaceForm edit={tool.edit} />}
  </div>;
}
