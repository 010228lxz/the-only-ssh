import { revealConnection } from "./connectionSweep";
import { AppButton } from "./AppButton";
import { GlassTabs, type GlassTabOption } from "./liquid-glass/glass-tabs";
import { useState } from "react";
import { Wrench, CodeXml, History, LayoutGrid, Pencil, Plus, Radio, Server, Trash2 } from "lucide-react";
import { useStore } from "../store";
import { type Snippet, type Workspace } from "../layout";
import { describeSession } from "../recovery";
import { insertInTerminal } from "../floating";
import "./HostActions.css";

const sections = [
  { key: "hosts", name: "Hosts", icon: Server },
  { key: "workspaces", name: "Workspaces", icon: LayoutGrid },
  { key: "snippets", name: "Snippets", icon: CodeXml },
] as const;

type Section = "recent" | typeof sections[number]["key"] | "operations" | "broadcast";
const libraryTabs: GlassTabOption<Section>[] = [
  { value: "recent", label: "Recent", icon: <History /> },
  ...sections.map(({ key, name, icon: Icon }) => ({ value: key, label: name, icon: <Icon /> })),
];

export function EditConnectionButton({ name, onClick, plain }: { name: string; onClick: () => void; plain?: boolean }) {
  const Button = plain ? "button" : AppButton;
  return <Button {...(plain ? {} : { quiet: true })} type="button" className="edit-connection" aria-label={`Edit connection ${name}`}
    title={`Edit ${name}`} onClick={onClick}><Pencil size={16} /></Button>;
}

export function SidebarMenu() {
  const mode = useStore(s => s.sideMode);
  const tool = useStore(s => s.tool?.kind);
  const active = useStore(s => s.sessions.find(x => x.id === s.activeId));
  const multiple = useStore(s => s.sessions.filter(x => x.connected && !x.local).length > 1);
  const options = [...libraryTabs];
  if (active?.connected && !active.local) options.push({ value: "operations", label: "Server Tools", icon: <Wrench /> });
  if (multiple) options.push({ value: "broadcast", label: "Broadcast", icon: <Radio /> });
  // A sheet borrows the highlight until it closes. The underlying library
  // stays mounted, including its filter, scroll position and draft state.
  const selected = tool === "operations" || tool === "broadcast" ? tool : mode;
  const choose = (value: Section) => {
    if (value === "operations") {
      if (active?.connected && !active.local) useStore.getState().openTool({ kind: value, sid: active.id });
    } else if (value === "broadcast") {
      if (multiple) useStore.getState().openTool({ kind: value });
    } else useStore.setState({ sideMode: value });
  };
  return <nav className="side-nav glass-ui" aria-label="Sidebar sections">
    <GlassTabs aria-label="Sidebar sections" orientation="vertical" size="lg" surface="hybrid"
      className="sidebar-tabs" options={options} value={options.find(o => o.value === selected)?.value ?? null}
      onValueChange={choose} />
  </nav>;
}

export function Library() {
  const { sideMode, hosts, snippets, workspaces, openDialog, connect, activeId, openTool, restore, saveLibrary } = useStore();
  const [deleting, setDeleting] = useState("");
  const [filter, setFilter] = useState("");
  const title = sections.find(s => s.key === sideMode)?.name;
  const add = () => {
    if (sideMode === "hosts") openDialog({ mode: "new", host: null });
    else openTool({ kind: sideMode === "snippets" ? "snippet" : "workspace" });
  };
  const rows = sideMode === "hosts" ? hosts.map(h => ({
    id: h.id, name: h.name, group: h.group, sub: h.username + "@" + h.host,
    choose: () => connect(h.id, undefined, { reveal: revealConnection }), edit: () => openDialog({ mode: "edit", host: h }), remove: null,
  })) : sideMode === "snippets" ? snippets.map(s => ({
    id: s.id, name: s.name, group: s.folder, sub: s.command,
    choose: () => activeId && openTool({ kind: "insert", snippet: s, sid: activeId }),
    edit: () => openTool({ kind: "snippet", edit: s }),
    remove: () => saveLibrary("snippets", snippets.filter(x => x !== s)),
  })) : workspaces.map(w => ({
    id: w.id, name: w.name, group: "", sub: workspaceSummary(w),
    choose: () => restore(w), edit: () => openTool({ kind: "workspace", edit: w }),
    remove: () => saveLibrary("workspaces", workspaces.filter(x => x !== w)),
  }));
  const visible = rows.filter(r => [r.name, r.group, r.sub].join(" ").toLowerCase().includes(filter.toLowerCase()));
  const groups = [...new Set(visible.map(row => row.group))].sort();
  return <div className="library">
    <div><strong>{title}</strong><AppButton className="icon-btn" title={`Add to ${title}`} onClick={add}><Plus size={16} /></AppButton></div>
    <input className="library-filter" placeholder={`Filter ${title?.toLowerCase()}`} value={filter} onChange={e => setFilter(e.target.value)} />
    {!visible.length && <p>{filter ? "No matches" : "Use + to add your first item."}</p>}
    {groups.map(group => <section key={group}>
      {group && <h4>{group}</h4>}
      {visible.filter(row => row.group === group).map(row =>
        <div className={sideMode === "hosts" ? "library-row host-entry" : "library-row"} key={row.id}>
          {sideMode === "hosts" ? (
            <button type="button" className="host-connect" onClick={row.choose}>
              <b>{row.name}</b><small>{row.sub}</small>
            </button>
          ) : (
            <AppButton quiet onClick={row.choose} title={row.sub}><b>{row.name}</b><small>{row.sub}</small></AppButton>
          )}
          {deleting === row.id ? <>
            <AppButton className="btn-mini" onClick={() => setDeleting("")}>Cancel</AppButton>
            <AppButton className="btn-mini danger" onClick={() => { row.remove?.(); setDeleting(""); }}>Delete</AppButton>
          </> : <>
            {sideMode === "hosts" ? <EditConnectionButton plain name={row.name} onClick={row.edit} /> :
              <AppButton quiet className="icon-btn" title={`Edit ${row.name}`} onClick={row.edit}><Pencil size={13} /></AppButton>}
            {row.remove && <AppButton quiet className="icon-btn" title={`Delete ${row.name}`} onClick={() => setDeleting(row.id)}><Trash2 size={13} /></AppButton>}
          </>}
        </div>)}
    </section>)}
  </div>;
}

export function workspaceSummary(w: Workspace) {
  const n = w.panes.filter(x => !x.split).length;
  return `${n} tab${n === 1 ? "" : "s"} · ${w.panes.length} terminal${w.panes.length === 1 ? "" : "s"}`;
}

// Some older WebViews support getRandomValues but lack randomUUID.
const libraryId = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, "0")).join("");
const unsafe = /[\x00-\x1f\x7f-\x9f]/;
const placeholder = /\{\{\s*([a-zA-Z_][\w.-]*)\s*\}\}/g;
const cancel = () => useStore.getState().openTool(null);
function finish(sideMode: "snippets" | "workspaces") {
  useStore.setState({ tool: null, sidebar: true, sideMode });
}

export function SnippetForm({ edit }: { edit?: Snippet }) {
  const { snippets, saveLibrary } = useStore();
  const [name, setName] = useState(edit?.name ?? "");
  const [folder, setFolder] = useState(edit?.folder ?? "");
  const [command, setCommand] = useState(edit?.command ?? "");
  return <form className="modal editor" onSubmit={e => {
    e.preventDefault();
    if (!name.trim() || !command.trim() || unsafe.test(command)) return;
    const item = { id: edit?.id ?? libraryId(), name: name.trim(), folder: folder.trim(), command };
    if (saveLibrary("snippets", [...snippets.filter(x => x.id !== item.id), item])) finish("snippets");
  }}>
    <div className="modal-title">{edit ? "Edit Snippet" : "New Snippet"}</div>
    <label className="field"><span>Name</span><input autoFocus required value={name} onChange={e => setName(e.target.value)} /></label>
    <label className="field"><span>Folder</span><input list="folders" placeholder="Optional" value={folder} onChange={e => setFolder(e.target.value)} /></label>
    <datalist id="folders">{[...new Set(snippets.map(s => s.folder))].map(f => <option key={f} value={f} />)}</datalist>
    <label className="field"><span>Command</span><textarea className="mono" required placeholder="journalctl -u {{service}} -n 50"
      value={command} onChange={e => setCommand(e.target.value)} /></label>
    <div className="modal-sub">Use {"{{variable}}"} for values to fill in later. Snippets are saved locally as plain text. Keep secrets out of them.</div>
    {unsafe.test(command) && <div className="form-error">Use one line without control characters.</div>}
    <div className="modal-btns">
      <AppButton type="button" className="btn-ghost" onClick={cancel}>Cancel</AppButton>
      <AppButton disabled={!name.trim() || !command.trim() || unsafe.test(command)} className="btn-primary">Save Snippet</AppButton>
    </div>
  </form>;
}

export function InsertSnippet({ snippet, sid }: { snippet: Snippet; sid: string }) {
  const [values, setValues] = useState(new Map<string, string>());
  const session = useStore(s => s.sessions.find(x => x.id === sid));
  const names = [...new Set(Array.from(snippet.command.matchAll(placeholder), m => m[1]))];
  const command = snippet.command.replace(placeholder, (match, key) => values.get(key) ?? match);
  const ready = session?.connected && !unsafe.test(command) && names.every(k => values.get(k));
  return <form className="modal editor" onSubmit={e => {
    e.preventDefault();
    if (!ready) return;
    cancel();
    insertInTerminal(sid, command);
  }}>
    <div className="modal-title">{snippet.name}</div>
    {names.map((k,i) => <label className="field" key={k}><span>{k}</span>
      <input required autoFocus={i === 0} autoComplete="off" value={values.get(k) ?? ""}
        onChange={e => setValues(new Map(values).set(k, e.target.value))} />
    </label>)}
    <pre>{command}</pre>
    <div className="modal-sub">{session?.connected
      ? `Check quoting before inserting into ${session.title}. Values are substituted literally. Press Enter in the terminal to run.`
      : "Connect to a host to insert a snippet."}</div>
    <div className="modal-btns">
      <AppButton type="button" className="btn-ghost" onClick={cancel}>Cancel</AppButton>
      <AppButton className="btn-primary" disabled={!ready}>Insert into Terminal</AppButton>
    </div>
  </form>;
}

export function WorkspaceForm({ edit }: { edit?: Workspace }) {
  const { workspaces, saveLibrary, activeId, tabs } = useStore();
  const [name, setName] = useState(edit?.name ?? "");
  const [replace, setReplace] = useState(!edit);
  return <form className="modal editor" onSubmit={e => {
    e.preventDefault();
    if (!name.trim() || !activeId) return;
    const layout = replace || !edit ? describeSession(useStore.getState()) : edit;
    const item = { ...layout, id: edit?.id ?? libraryId(), name: name.trim() };
    if (saveLibrary("workspaces", [...workspaces.filter(x => x.id !== item.id), item])) finish("workspaces");
  }}>
    <div className="modal-title">{edit ? "Edit Workspace" : "Save Workspace"}</div>
    <label className="field"><span>Name</span><input required autoFocus value={name} onChange={e => setName(e.target.value)} /></label>
    {edit && <label className="check-row"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} />Replace with current layout</label>}
    {replace && <div className="modal-sub">Save the current {tabs.length === 1 ? "tab" : `${tabs.length} tabs`}, split positions and remote folders. Reopening creates fresh sessions alongside your open tabs. Shell folders reported via OSC 7 are offered for review.</div>}
    <div className="modal-btns">
      <AppButton type="button" className="btn-ghost" onClick={cancel}>Cancel</AppButton>
      <AppButton className="btn-primary" disabled={!name.trim() || !activeId}>Save Workspace</AppButton>
    </div>
  </form>;
}
