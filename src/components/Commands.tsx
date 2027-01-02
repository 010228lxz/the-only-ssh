import { NewGroup } from "./Hosts";
import RunCommand from "./Productivity";
import { revealConnection } from "./connectionSweep";
import Operations from "./Operations";
import { stopBroadcast, toggleBroadcast, useBroadcast } from "../broadcast";
import RemoteSearch from "./RemoteSearch";
import Broadcast from "./Broadcast";
import { away, dockTab, floatTab, findInWindow } from "../floating";
import FolderSync from "./FolderSync";
import SearchPalette, { type Layer, type SearchItem } from "./SearchPalette";
import { useEffect, useEffectEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Activity, ArrowDownUp, CodeXml, Columns2, File, FileCode, Folder, LayoutGrid, Radio,
  Maximize2, Minimize2, PanelLeft, Pencil, Plus, Rows2, Search, Server, Settings, SquareTerminal, Type, type LucideIcon,
} from "lucide-react";
import { useStore } from "../store";
import { isMac, sessionTitle, terminals } from "../util";
import { leaves } from "../layout";
import { actionFor, shortcutLabel, useShortcutLabel, useShortcutsStore } from "../shortcuts";
import { adjustFontSize } from "../theme";
import { InsertSnippet, SnippetForm, WorkspaceForm, workspaceSummary } from "./Library";

type Actions = { settings: () => void; config: () => void };

export function findTerminal() {
  const sid = useStore.getState().activeId;
  if (sid && away(sid)) return findInWindow(sid);
  useStore.setState({ finding: true, view: "terminal", tool: null });
  document.querySelector<HTMLInputElement>(".term-find input")?.select();
}

function sessionCommand(action: string) {
  const state = useStore.getState();
  const current = state.sessions.find(s => s.id === state.activeId);
  if (!current || state.view === "library") return;
  if (action === "toggleSftp") {
    const open = state.view === "sftp" || (!state.terminalFocus && (current.fileMode ?? "dock") === "dock");
    state.setFilesMode(open ? "hidden" : "dock");
  }
  if (action === "sftpTab") state.setFilesMode("tab");
  if (action === "splitRight") state.splitPane("right");
  if (action === "splitDown") state.splitPane("down");
}

export function useMacMenu(blocked: boolean, settings: () => void) {
  const active = useStore(s => s.view === "library" ? undefined : s.sessions.find(x => x.id === s.activeId));
  const terminal = !!active;
  const remote = terminal && !active.local;
  const right = useShortcutLabel("splitRight");
  const down = useShortcutLabel("splitDown");
  const dock = useShortcutLabel("toggleSftp");
  const tab = useShortcutLabel("sftpTab");
  useEffect(() => {
    if (!isMac()) return;
    void invoke("update_session_menu", { available: !blocked, terminal, remote, shortcuts: [right, down, dock, tab] })
      .catch(() => useStore.getState().showToast("Could not update the macOS menu"));
  }, [blocked, terminal, remote, right, down, dock, tab]);

  const run = useEffectEvent((action: string) => {
    if (blocked || document.querySelector(".modal-mask, [aria-modal=true]")) return;
    const state = useStore.getState();
    if (action === "settings") settings();
    else if (action === "newConnection") state.openDialog({ mode: "new", host: null });
    else if (action === "localTerminal") void state.connect("@local", undefined, { reuse: false });
    else sessionCommand(action);
  });
  useEffect(() => {
    if (!isMac()) return;
    const subscription = listen<string>("menu:command", ({ payload }) => run(payload));
    // Also support webviews that receive the keystroke before AppKit.
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest(".shortcut-record[aria-pressed=true]")) return;
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.code !== "Comma" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) run("settings");
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      void subscription.then(unlisten => unlisten());
    };
  }, []);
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
      if (action === "broadcast" && useBroadcast.getState().live) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) stopBroadcast();
        return;
      }
      // The terminal handles clipboard commands itself, only while focused.
      if (!action || action === "copy" || action === "paste" || document.querySelector(".modal-mask")) return;
      const state = useStore.getState();
      if (state.view === "library" && action !== "history" && action !== "palette" && !action.startsWith("font")) {
        const search = document.querySelector<HTMLInputElement>(".library-search input");
        if (action === "find" && search) {
          event.preventDefault();
          search.focus();
        }
        return;
      }
      if (!state.activeId && action !== "palette" && action !== "history" && !action.startsWith("font")) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === "fontIncrease") return adjustFontSize(1);
      if (action === "fontDecrease") return adjustFontSize(-1);
      if (action === "fontReset") return adjustFontSize(0);
      if (event.repeat) return;
      if (action === "history") return state.openTool({ kind: "operations", page: "History", sid: state.activeId ?? "" });
      if (action === "palette") return state.openTool({ kind: "palette" });
      if (action === "broadcast") return toggleBroadcast();
      if (action === "find") return findTerminal();
      sessionCommand(action);
    };
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
}

function Palette({ settings, config, initial }: Actions & { initial?: string }) {
  const { activeId, terminalFocus, hosts, sessions, files, snippets, workspaces, openTool, openDialog,
    connect, restore, setActive, view, setView, splitPane, toggleSidebar, tabs, detachPane } = useStore();
  const bindings = useShortcutsStore();
  const items: SearchItem[] = [];
  const add = (name: string, hint: string, icon: LucideIcon, run: () => void, layer: Layer = "Commands") =>
    items.push({ name, hint, icon, run, layer });
  const show = useStore(s => s.showLibrary);
  const active = sessions.find(s => s.id === activeId);
  if (activeId && active) {
    add("Find in Terminal", shortcutLabel(bindings.find), Search, findTerminal);
    if (sessions.some(s => s.connected && !s.local)) {
      add("Toggle Live Broadcast", shortcutLabel(bindings.broadcast), Radio, toggleBroadcast);
      add("Broadcast Command", "Send input to terminal prompts", Radio, () => openTool({ kind: "broadcast" }));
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
      () => openTool({ kind: "insert", snippet: s, sid: activeId }), "Library");
    add("New Terminal", active.title, Plus, () => connect(active.hostId, undefined, { reuse: false, reveal: revealConnection }));
    add("Split Right · Local Terminal", "This computer", Columns2, () => splitPane("right","@local"));
    if (!active.local) {
    if (active.connected) {
      add("Search Remote Files", "/ · Name or content", Search, () => openTool({ kind: "remoteSearch", sid: activeId }));
      for (const page of ["Tunnels","Docker","Services","Alerts"] as const) {
        add(page, "Server Tools · " + ({ Tunnels:"Port forwarding SOCKS5", Docker:"Containers", Services:"systemd", Alerts:"Resource thresholds" })[page],
          Server, () => openTool({kind:"operations",sid:activeId,page}));
      }
    }
    const dockShown = view === "sftp" || (!terminalFocus && (active.fileMode ?? "dock") === "dock");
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
    if (view === "terminal") add(terminalFocus ? "Restore layout" : "Focus terminal", "View", terminalFocus ? Minimize2 : Maximize2,
      () => useStore.setState(s => ({ terminalFocus: !s.terminalFocus })));
    add("Show Monitor", "Sidebar", Activity, () => useStore.setState({ terminalFocus: false, sideMode: "monitor", sidebar: true, view: "terminal" }));
    if (!active.local) add(view === "monitor" ? "Back to Terminal" : "Open Full Monitor", "View", Activity,
      () => setView(view === "monitor" ? "terminal" : "monitor"));
  }
  add("Local Terminal", "This computer", SquareTerminal, () => connect("@local",undefined,{reuse:false}));
  add("Increase Font Size", shortcutLabel(bindings.fontIncrease), Type, () => adjustFontSize(1));
  add("Decrease Font Size", shortcutLabel(bindings.fontDecrease), Type, () => adjustFontSize(-1));
  add("Restore Default Font Size", shortcutLabel(bindings.fontReset), Type, () => adjustFontSize(0));
  add("Show Hosts", "Library", Server, () => show("hosts"));
  add("Show Snippets", "Library", CodeXml, () => show("snippets"));
  add("Show Workspaces", "Library", LayoutGrid, () => show("workspaces"));
  add("Host Group Dashboard", "Connected servers", LayoutGrid, ()=>show("dashboard"));
  add("Multi-host Command", "Collect output and exit codes", SquareTerminal, ()=>openTool({ kind: "run" }));
  add("Git Inspector", "Read-only repository", FileCode, ()=>openTool({ kind: "operations", page: "Git", sid: activeId ?? "" }));
  add("Command History", shortcutLabel(bindings.history), Search, ()=>openTool({ kind: "operations", page: "History", sid: activeId ?? "" }));
  add("SSH Key Manager", "Generate or import a key", Server, ()=>show("keys"));
  add("Folder Sync", "Settings and host metadata", Folder, () => openTool({kind:"sync"}));
  add("Quick Connect", "Temporary SSH session", SquareTerminal, ()=>openDialog({mode:"new",quick:true,host:null}));
  add("Import SSH Config", "~/.ssh/config", Server, ()=>openDialog({mode:"new",importConfig:true,host:null}));
  add("New Connection", "SSH", Plus, () => openDialog({ mode: "new", host: null }));
  add("Settings", "Appearance, shortcuts and connections", Settings, settings);
  add("Edit SSH Config", "~/.ssh/config", FileCode, config);
  add("Transfers", "Uploads and downloads", ArrowDownUp, () => document.querySelector<HTMLButtonElement>(".tb-tx-btn")?.click());
  for (const w of workspaces) add(w.name, "Workspace · " + workspaceSummary(w), LayoutGrid, () => restore(w), "Library");
  for (const s of sessions) add(sessionTitle(sessions, s), "Switch terminal", SquareTerminal, () => setActive(s.id), "Library");
  for (const h of hosts) {
    const address = `${h.username}@${h.host}:${h.port} · ${h.group}`;
    add(h.name, "Connect · " + address, Server, () => connect(h.id, undefined, { reveal: revealConnection }), "Hosts");
    add("Edit Connection · " + h.name, address, Pencil, () => openDialog({ mode: "edit", host: h }));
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
      }, "Files");
    }
  }
  return <SearchPalette remote={active?.connected && !active.local ? query =>
    openTool({ kind:"remoteSearch", sid:active.id, query }) : undefined} items={items} initial={initial} dismiss={() => openTool(null)} />;
}

export function Commands(props: Actions) {
  const { tool, openTool } = useStore();
  useEffect(() => {
    if (!tool) return;
    const close = (e: KeyboardEvent) => { if (!e.isComposing && !e.defaultPrevented && e.key === "Escape") openTool(null); };
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
      requestAnimationFrame(() => {
        const id = useStore.getState().activeId;
        if (id && useStore.getState().view === "terminal" && !document.querySelector(".modal-mask, .term-find, .tx-menu")) terminals.get(id)?.term.focus();
      });
    };
  }, [tool, openTool]);
  if (!tool) return null;
  return <div className={`modal-mask tools ${tool.kind === "palette" ? "search-mask" : ""}`} onMouseDown={e => { if (e.target === e.currentTarget) openTool(null); }}>
    {tool.kind === "run" && <RunCommand {...tool} />}
    {tool.kind === "group" && <NewGroup />}
    {tool.kind === "operations" && <Operations {...tool} />}
    {tool.kind === "remoteSearch" && <RemoteSearch {...tool} />}
    {tool.kind === "broadcast" && <Broadcast initialLive={tool.live} />}
    {tool.kind === "sync" && <FolderSync />}
    {tool.kind === "palette" && <Palette {...props} initial={tool.query} />}
    {tool.kind === "snippet" && <SnippetForm edit={tool.edit} />}
    {tool.kind === "insert" && <InsertSnippet {...tool} />}
    {tool.kind === "workspace" && <WorkspaceForm edit={tool.edit} />}
  </div>;
}
