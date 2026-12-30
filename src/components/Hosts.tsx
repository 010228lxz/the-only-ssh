import { useState } from "react";
import { Box, Braces, Database, FolderPlus, Globe, HardDrive, LayoutGrid, List, Plus, Search, Server, X } from "lucide-react";
import { useStore } from "../store";
import { errorMessage } from "../errors";
import { readRecent } from "./Sidebar";
import { AppButton } from "./AppButton";
import { EditConnectionButton } from "./Library";
import { connectionFrom } from "./connectionSweep";
import { GlassSelect } from "./liquid-glass/glass-select";
import { GlassTabs } from "./liquid-glass/glass-tabs";

const layouts = [
  { value: "grid", label: "", "aria-label": "Grid view", icon: <LayoutGrid /> },
  { value: "list", label: "", "aria-label": "List view", icon: <List /> },
] as const;
const filters = [
  { value: "all", label: "All" }, { value: "recent", label: "Recent" }, { value: "connected", label: "Connected" },
] as const;

function hostIcon(name: string) {
  if (/postgres|mysql|redis|database|\bdb\b/i.test(name)) return Database;
  if (/web|www|proxy/i.test(name)) return Globe;
  if (/build|docker|container/i.test(name)) return Box;
  if (/api|dev/i.test(name)) return Braces;
  if (/storage|nas\b|backup/i.test(name)) return HardDrive;
  return Server;
}

// Groups are stored on the profiles. Assign the first member in one existing host save.
export function NewGroup() {
  const { hosts, saveHost, openTool } = useStore();
  const [name, setName] = useState("");
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const group = name.trim();
  const duplicate = hosts.some(h => h.group.toLowerCase() === group.toLowerCase());
  const host = hosts.find(h => h.id === id);
  return <form className="modal editor" role="dialog" aria-label="New group" onSubmit={async e => {
    e.preventDefault();
    if (!host || !group || duplicate || busy) return;
    setBusy(true);
    try {
      await saveHost({ ...host, group });
      if (useStore.getState().tool?.kind === "group") openTool(null);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }}>
    <div className="modal-title">New group</div>
    <label className="field"><span>Group name</span>
      <input autoFocus required value={name} disabled={busy} onChange={e => setName(e.target.value)} />
    </label>
    <div className="glass-ui">
      <GlassSelect label="First host" placeholder="Choose a host to move" disabled={busy} value={id}
        search={hosts.length > 6 ? "Search hosts" : undefined}
        options={hosts.map(h => ({ value: h.id, label: h.name + " · " + h.group }))}
        onValueChange={setId} />
    </div>
    <div className="modal-sub">{host ? `Move ${host.name} from ${host.group} to this group.` :
      "Each host belongs to one group. You can move more hosts by editing their Group field."}</div>
    {(duplicate || error) && <div className="form-error">{duplicate ? "This group already exists." : error}</div>}
    <div className="modal-btns">
      <AppButton type="button" className="btn-ghost" onClick={() => openTool(null)}>Cancel</AppButton>
      <AppButton className="btn-primary" disabled={!host || !group || duplicate || busy}>Create group</AppButton>
    </div>
  </form>;
}

export default function Hosts() {
  const { hosts, hostsError, sessions, openDialog, openTool, connect } = useStore();
  const [layout, setLayout] = useState<"grid" | "list">(() => localStorage.getItem("linuxssh.hostLayout") === "list" ? "list" : "grid");
  const [filter, setFilter] = useState<"all" | "recent" | "connected">("all");
  const [query, setQuery] = useState("");
  const [selected, select] = useState("");
  const [recent] = useState(readRecent);
  const connected = new Set(sessions.filter(s => s.connected && !s.local).map(s => s.hostId));
  const groups = new Map<string, number>();
  const colors = new Map<string, number>();
  hosts.forEach((h, index) => {
    groups.set(h.group, (groups.get(h.group) ?? 0) + 1);
    colors.set(h.id, index % 6);
  });
  const group = groups.has(selected) ? selected : "";
  const term = query.trim().toLowerCase();
  const source = filter === "recent" ? recent.flatMap(id => hosts.filter(h => h.id === id)) : hosts;
  const visible = source.filter(h => (!group || h.group === group) && (filter !== "connected" || connected.has(h.id))
    && `${h.name} ${h.group} ${h.username}@${h.host}:${h.port}`.toLowerCase().includes(term));
  const folders = [...groups.keys()].sort((a,b) => a.localeCompare(b))
    .map((name, i) => ({ name, color: i % 6 })).filter(g => !term || g.name.toLowerCase().includes(term));
  return <>
    <header className="library-heading">
      <h1>Hosts</h1>
      {!!hosts.length && <AppButton className="btn-ghost" onClick={() => openTool({ kind: "group" })}><FolderPlus size={17} />New group</AppButton>}
      <AppButton className="btn-primary" onClick={() => openDialog({ mode: "new", host: null })}><Plus size={17} />New host</AppButton>
    </header>
    <div className="library-line glass-ui">
      <label className="library-search">
        <Search size={17} /><input type="search" aria-label="Search hosts" placeholder="Search hosts, groups or addresses"
          value={query} onChange={e => setQuery(e.target.value)} />
      </label>
      <GlassTabs aria-label="Host layout" options={layouts} value={layout}
        onValueChange={value => { setLayout(value); localStorage.setItem("linuxssh.hostLayout",value); }} />
    </div>
    {hostsError && <p role="alert">{hostsError}</p>}
    {!!folders.length && <section>
      <div className="library-line"><h2>Groups <small>{folders.length}</small></h2></div>
      <div className="host-tiles">
        {folders.map(({name: g, color}) => <button key={g} data-color={color} type="button" className="host-folder" aria-pressed={g === group}
          onClick={() => select(g === group ? "" : g)}>
          <svg width="38" height="32" viewBox="0 0 38 32" aria-hidden="true">
            <path fill="currentColor" d="M0 6Q0 2 4 2H13L18 6H34Q38 6 38 10V25Q38 30 34 30H4Q0 30 0 26Z" />
            <path fill="white" opacity=".23" d="M0 14Q0 10 4 10H34Q38 10 38 14V26Q38 30 34 30H4Q0 30 0 26Z" />
            <path stroke="white" opacity=".55" d="M3 10H35" />
          </svg>
          <span><b>{g}</b><small>{groups.get(g)} {groups.get(g) === 1 ? "host" : "hosts"}</small></span>
        </button>)}
      </div>
    </section>}
    <section>
      <div className="library-line host-filters glass-ui">
        <h2>{group || "Hosts"} <small>{visible.length}</small></h2>
        {group && <AppButton className="icon-btn" title="All groups" onClick={() => select("")}><X size={14} /></AppButton>}
        <GlassTabs aria-label="Filter hosts" size="sm" options={filters} value={filter} onValueChange={setFilter} />
      </div>
      <div className="host-tiles" data-layout={layout}>
        {visible.map(h => {
          const Icon = hostIcon(h.name);
          const address = h.username + "@" + h.host + (h.port === 22 ? "" : ":" + h.port);
          return <article className="host-tile" key={h.id} data-color={colors.get(h.id)}>
            <button type="button" className="host-connect"
              onClick={event => connect(h.id, undefined, connectionFrom(event.currentTarget))}>
              <span className="host-symbol"><Icon size={21} />{connected.has(h.id) && <i role="img" aria-label="Connected" />}</span>
              <span><b>{h.name}</b><small>{address}</small></span>
              {layout === "list" && <small>{h.group}</small>}
            </button>
            <EditConnectionButton plain name={h.name} onClick={() => openDialog({ mode: "edit", host: h })} />
          </article>;
        })}
      </div>
      {!visible.length && !hostsError && <p className="library-empty">{!hosts.length ? "Create your first host to get started." :
        !term && !group && filter === "connected" ? "No connected hosts." : !term && !group && filter === "recent" ? "No recent hosts." : "No matching hosts."}</p>}
    </section>
  </>;
}
