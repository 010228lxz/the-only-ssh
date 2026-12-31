import { useState } from "react";
import { ArrowUpRight, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useStore, libraryLabels } from "../store";
import { addPane, type Pane, type Workspace } from "../layout";
import { AppButton } from "./AppButton";
import { connectionFrom } from "./connectionSweep";
import { workspaceSummary } from "./Library";
import Hosts from "./Hosts";
import { Dashboard } from "./Productivity";
import Operations from "./Operations";
import KeyManager from "./KeyManager";

export default function LibraryView() {
  const page = useStore(s => s.libraryPage);
  const active = useStore(s => s.activeId);
  const imported = useStore(s=>s.imported);
  return <div key={page} className="library-view panel-scroll" role="region" aria-label={libraryLabels[page]}>
    <div className="library-body">
      {page === "hosts" && <Hosts key={imported?.join(",") ?? "all"} />}
      {page === "workspaces" && <Workspaces />}
      {page === "snippets" && <Snippets />}
      {page === "keys" && <>
        <header className="library-heading"><h1>SSH Keys</h1></header>
        <div className="productivity"><KeyManager /></div>
      </>}
      {page === "dashboard" && <Dashboard />}
      {page === "operations" && <Operations embedded sid={active ?? ""} />}
    </div>
  </div>;
}

function ItemActions({ name, edit, remove }: { name: string; edit: () => void; remove: () => void }) {
  const [confirm, setConfirm] = useState(false);
  return confirm ? <>
    <AppButton className="btn-mini" onClick={() => setConfirm(false)}>Cancel</AppButton>
    <AppButton className="btn-mini danger" onClick={remove}>Delete</AppButton>
  </> : <>
    <AppButton quiet className="icon-btn" title={"Edit " + name} onClick={edit}><Pencil size={15} /></AppButton>
    <AppButton quiet className="icon-btn" title={"Delete " + name} onClick={() => setConfirm(true)}><Trash2 size={15} /></AppButton>
  </>;
}

function PreviewPane({ pane, active }: { pane: Pane; active: string }) {
  if (typeof pane === "string") return <span className="preview-leaf" data-active={pane === active}><i /><i /><i /></span>;
  const sizes = pane.ratio + "fr " + (1 - pane.ratio) + "fr";
  return <span className="preview-split" style={pane.axis === "right" ? { gridTemplateColumns: sizes } : { gridTemplateRows: sizes }}>
    <PreviewPane pane={pane.a} active={active} />
    <PreviewPane pane={pane.b} active={active} />
  </span>;
}

function LayoutPreview({ item }: { item: Workspace }) {
  const tabs = item.panes.reduce<Pane[]>((tree, { split }, i) =>
    addPane(tree, String(i), split && { ...split, from: String(split.from) }), []);
  return <div className="layout-preview" aria-hidden="true">
    {tabs.map((pane,i) => <PreviewPane key={i} pane={pane} active={String(item.active)} />)}
  </div>;
}

function Workspaces() {
  const { activeId, workspaces, hosts, openTool, saveLibrary, restore } = useStore();
  return <>
    <header className="library-heading">
      <h1>Workspaces</h1>
      <AppButton className="btn-primary" disabled={!activeId} onClick={() => openTool({ kind: "workspace" })}>
        <Plus size={17} />New workspace
      </AppButton>
    </header>
    {!activeId && <div className="library-prompt">Open a terminal to save a new workspace.
      <AppButton className="btn-ghost" onClick={() => useStore.getState().showLibrary("hosts")}>Choose host</AppButton>
    </div>}
    <section>
      <div className="library-line"><h2>Saved layouts <small>{workspaces.length}</small></h2></div>
      <div className="workspace-tiles">
        {workspaces.map(item => {
          const names = item.panes.map(p => p.hostId === "@local" ? "Local terminal" :
            hosts.find(h => h.id === p.hostId)?.name ?? "Removed host");
          return <article key={item.id}>
            <LayoutPreview item={item} />
            <div className="library-line">
              <b>{item.name}</b>
              <ItemActions name={item.name} edit={() => openTool({ kind: "workspace", edit: item })}
                remove={() => saveLibrary("workspaces", workspaces.filter(w => w !== item))} />
              <AppButton className="btn-mini" onClick={e => restore(item, connectionFrom(e.currentTarget))}>
                Open <ArrowUpRight size={15} />
              </AppButton>
            </div>
            <small>{workspaceSummary(item)} · {names.join(" / ")}</small>
          </article>;
        })}
      </div>
      {!workspaces.length && activeId && <p className="library-empty">Save your open tabs, split panes and folders as a workspace.</p>}
    </section>
  </>;
}

function Snippets() {
  const { activeId, snippets, openTool, saveLibrary } = useStore();
  const [filter, setFilter] = useState("");
  const visible = snippets.filter(s => [s.name, s.folder, s.command].join(" ").toLowerCase().includes(filter.trim().toLowerCase()));
  return <>
    <header className="library-heading">
      <h1>Snippets</h1>
      <AppButton className="btn-primary" onClick={() => openTool({ kind: "snippet" })}><Plus size={17} />New snippet</AppButton>
    </header>
    {!!snippets.length && <label className="library-search"><Search size={17} />
      <input type="search" placeholder="Filter snippets" value={filter} onChange={e => setFilter(e.target.value)} />
    </label>}
    <div className="library">
      {!visible.length && <p className="library-empty">{filter ? "No matching snippets." : "Save commands to insert into your terminal."}</p>}
      {[...new Set(visible.map(s => s.folder))].sort().map(folder => <section key={folder}>
        {folder && <h4>{folder}</h4>}
        {visible.filter(s => s.folder === folder).map(s => <div className="library-row" key={s.id}>
          <button disabled={!activeId} onClick={() => activeId && openTool({ kind: "insert", snippet: s, sid: activeId })}>
            <b>{s.name}</b><small>{s.command}</small>
          </button>
          <ItemActions name={s.name} edit={() => openTool({ kind: "snippet", edit: s })}
            remove={() => saveLibrary("snippets", snippets.filter(x => x !== s))} />
        </div>)}
      </section>)}
    </div>
  </>;
}
