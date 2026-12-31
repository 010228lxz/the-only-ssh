import { AppButton } from "./AppButton";
import { GlassTabs, type GlassTabOption } from "./liquid-glass/glass-tabs";
import { useState } from "react";
import { Wrench, CodeXml, KeyRound, LayoutDashboard, PanelsTopLeft, Pencil, Radio, Server } from "lucide-react";
import { libraryLabels, useStore, type LibraryPage } from "../store";
import { type Snippet, type Workspace } from "../layout";
import { describeSession } from "../recovery";
import { insertInTerminal } from "../floating";
import "./HostActions.css";

type Section = LibraryPage | "broadcast";
const libraryTabs: GlassTabOption<Section>[] = [
  { value: "hosts", label: libraryLabels.hosts, icon: <Server /> },
  { value: "workspaces", label: libraryLabels.workspaces, icon: <PanelsTopLeft /> },
  { value: "snippets", label: libraryLabels.snippets, icon: <CodeXml /> },
  { value: "keys", label: libraryLabels.keys, icon: <KeyRound /> },
];
const managementTabs: GlassTabOption<Section>[] = [
  { value: "dashboard", label: libraryLabels.dashboard, icon: <LayoutDashboard /> },
  { value: "operations", label: libraryLabels.operations, icon: <Wrench /> },
];

export function SidebarMenu() {
  const { view, libraryPage, tool, showLibrary, openTool } = useStore();
  const multiple = useStore(s => s.sessions.filter(x => x.connected && !x.local).length > 1);
  const manage = [...managementTabs];
  if (multiple && view === "terminal") manage.push({ value: "broadcast", label: "Broadcast", icon: <Radio /> });
  const selected = tool?.kind === "operations" || tool?.kind === "broadcast" ? tool.kind
    : view === "library" ? libraryPage : null;
  const tabs = (name: string, options: GlassTabOption<Section>[]) => <>
    <h3>{name}</h3>
    <GlassTabs aria-label={name} orientation="vertical" size="lg" surface="hybrid"
      className="sidebar-tabs" options={options} value={options.find(o => o.value === selected)?.value ?? null}
      onValueChange={value => value === "broadcast" ? openTool({ kind: value }) : showLibrary(value)} />
  </>;
  return <nav className="side-nav library-nav glass-ui" aria-label="Sidebar sections">
    {tabs("Library", libraryTabs)}
    {tabs("Manage", manage)}
  </nav>;
}

export function EditConnectionButton({ name, onClick, plain }: { name: string; onClick: () => void; plain?: boolean }) {
  const Button = plain ? "button" : AppButton;
  return <Button {...(plain ? {} : { quiet: true })} type="button" className="edit-connection" aria-label={`Edit connection ${name}`}
    title={`Edit ${name}`} onClick={onClick}><Pencil size={16} /></Button>;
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

export function SnippetForm({ edit }: { edit?: Snippet }) {
  const { snippets, saveLibrary } = useStore();
  const [name, setName] = useState(edit?.name ?? "");
  const [folder, setFolder] = useState(edit?.folder ?? "");
  const [command, setCommand] = useState(edit?.command ?? "");
  return <form className="modal editor" onSubmit={e => {
    e.preventDefault();
    if (!name.trim() || !command.trim() || unsafe.test(command)) return;
    const item = { id: edit?.id ?? libraryId(), name: name.trim(), folder: folder.trim(), command };
    if (saveLibrary("snippets", [...snippets.filter(x => x.id !== item.id), item])) useStore.getState().showLibrary("snippets");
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
  const temporary = useStore(s=>s.sessions.some(x=>!!x.temporary));
  return <form className="modal editor" onSubmit={e => {
    e.preventDefault();
    if (!name.trim() || (replace && (!activeId || temporary))) return;
    const layout = replace || !edit ? describeSession(useStore.getState()) : edit;
    const item = { ...layout, id: edit?.id ?? libraryId(), name: name.trim() };
    if (saveLibrary("workspaces", [...workspaces.filter(x => x.id !== item.id), item])) useStore.getState().showLibrary("workspaces");
  }}>
    <div className="modal-title">{edit ? "Edit Workspace" : "Save Workspace"}</div>
    <label className="field"><span>Name</span><input required autoFocus value={name} onChange={e => setName(e.target.value)} /></label>
    {edit && <label className="check-row"><input type="checkbox" disabled={!activeId} checked={replace} onChange={e => setReplace(e.target.checked)} />Replace with current layout</label>}
    {replace && temporary && <p role="alert">Close temporary Quick Connect sessions before saving a workspace.</p>}
    {replace && <div className="modal-sub">Save the current {tabs.length === 1 ? "tab" : `${tabs.length} tabs`}, split positions and remote folders. Reopening creates fresh sessions alongside your open tabs. Shell folders reported via OSC 7 are offered for review.</div>}
    <div className="modal-btns">
      <AppButton type="button" className="btn-ghost" onClick={cancel}>Cancel</AppButton>
      <AppButton className="btn-primary" disabled={!name.trim() || (replace && (!activeId || temporary))}>Save Workspace</AppButton>
    </div>
  </form>;
}
