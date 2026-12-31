import { StylePicker, saveStyle, useStyles, type ProfileStyle, chosenIcon } from "./ProfileStyle";
import { Favorite } from "./Welcome";
import { useFavorites } from "../favorites";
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
  { value: "all", label: "All" }, { value:"favorites", label:"Favorites" }, { value: "recent", label: "Recent" }, { value: "connected", label: "Connected" },
] as const;

function hostIcon(name: string) {
  if (/postgres|mysql|redis|database|\bdb\b/i.test(name)) return Database;
  if (/web|www|proxy/i.test(name)) return Globe;
  if (/build|docker|container/i.test(name)) return Box;
  if (/api|dev/i.test(name)) return Braces;
  if (/storage|nas\b|backup/i.test(name)) return HardDrive;
  return Server;
}

// Groups are stored on the profiles. Keep failed moves selected if an earlier profile was already saved.
export function NewGroup() {
  const { hosts, saveHost, openTool } = useStore();
  const [style, setStyle] = useState<ProfileStyle>({});
  const [name, setName] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [moved, setMoved] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const group = name.trim();
  const duplicate = hosts.some(h => !moved.includes(h.id) && h.group.toLowerCase() === group.toLowerCase());
  const members = hosts.filter(h => ids.includes(h.id));
  const available = hosts.filter(h => !ids.includes(h.id) && !moved.includes(h.id));
  return <form className="modal editor group-editor" role="dialog" aria-modal="true" aria-label="New group" onSubmit={async e => {
    e.preventDefault();
    if (!members.length || !group || duplicate || busy) return;
    setBusy(true);
    try {
      for (const host of members) {
        await saveHost({ ...host, group });
        if (host === members[0] && !saveStyle("group:" + group, style)) useStore.getState().showToast("Could not save group appearance");
        setMoved(previous => [...previous, host.id]);
        setIds(previous => previous.filter(id => id !== host.id));
      }
      if (useStore.getState().tool?.kind === "group") openTool(null);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }}>
    <div className="modal-title">New group</div>
    <label className="field"><span>Group name</span>
      <input autoFocus required value={name} disabled={busy || !!moved.length} onChange={e => setName(e.target.value)} />
    </label>
    <StylePicker value={style} change={setStyle} disabled={busy || !!moved.length}/>
    <div className="glass-ui">
      <GlassSelect label={members.length ? "Add another host" : "First host"}
        placeholder={available.length ? "Choose a host to move" : "All hosts selected"}
        disabled={busy || !available.length} value={null}
        search={hosts.length > 6 ? "Search hosts" : undefined}
        options={available.map(h => ({ value: h.id, label: h.name + " · " + h.group }))}
        onValueChange={id => { if (id) setIds(previous => [...previous, id]); }} />
    </div>
    <div className="modal-sub" role="status">
      {!!moved.length && <span>{moved.length} moved. </span>}
      {members.length ? `Move ${members.length} ${members.length === 1 ? "host" : "hosts"} to ${group || "the new group"}` :
        "Each host belongs to one group. Choose one or more hosts to move."}
    </div>
    {!!members.length && <div className="group-members">
      {members.map(host => <div key={host.id}>
        <span>{host.name} · {host.group}</span>
        <button type="button" disabled={busy} className="icon-btn" aria-label={"Remove " + host.name}
          onClick={() => setIds(ids.filter(id => id !== host.id))}><X size={15}/></button>
      </div>)}
    </div>}
    {(duplicate || error) && <div className="form-error">{duplicate ? "This group already exists." : error}</div>}
    <div className="modal-btns">
      <AppButton type="button" className="btn-ghost" disabled={busy} onClick={() => openTool(null)}>{moved.length ? "Done" : "Cancel"}</AppButton>
      <AppButton className="btn-primary" disabled={!members.length || !group || duplicate || busy}>{busy ? "Moving…" : moved.length ? "Move remaining" : "Create group"}</AppButton>
    </div>
  </form>;
}

export default function Hosts() {
  const { hosts, hostsError, sessions, openDialog, openTool, connect } = useStore();
  const styles = useStyles();
  const [layout, setLayout] = useState<"grid" | "list">(() => localStorage.getItem("linuxssh.hostLayout") === "list" ? "list" : "grid");
  const [filter, setFilter] = useState<"favorites" | "all" | "recent" | "connected">("all");
  const [query, setQuery] = useState("");
  const [selected, select] = useState("");
  const [recent] = useState(readRecent);
  const favorites=useFavorites(s=>s.ids);
  const imported=useStore(s=>s.imported);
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
  const visible = source.filter(h => (!imported || imported.includes(h.id)) && (filter!=="favorites" || favorites.includes(h.id)) && (!group || h.group === group) && (filter !== "connected" || connected.has(h.id))
    && `${h.name} ${h.group} ${h.username}@${h.host}:${h.port}`.toLowerCase().includes(term));
  const folders = [...groups.keys()].sort((a,b) => a.localeCompare(b))
    .map((name, i) => ({ name, color: i % 6 })).filter(g => !term || g.name.toLowerCase().includes(term));
  return <>
    <header className="library-heading">
      <h1>Hosts</h1>
      <AppButton className="btn-ghost" onClick={()=>openDialog({mode:"new",host:null,importConfig:true})}>Import SSH Config</AppButton>
      {!!hosts.length && <AppButton className="btn-ghost" onClick={() => openTool({ kind: "group" })}><FolderPlus size={17} />New group</AppButton>}
      <AppButton className="btn-primary" onClick={() => openDialog({ mode: "new", host: null })}><Plus size={17} />New Connection</AppButton>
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
    {imported && <div className="library-line">Imported hosts ({imported.length})<AppButton className="btn-mini" onClick={()=>useStore.setState({imported:undefined})}>Show all hosts</AppButton></div>}
    {!imported && !!folders.length && <section>
      <div className="library-line"><h2>Groups <small>{folders.length}</small></h2></div>
      <div className="host-tiles">
        {folders.map(({name: g, color}) => {
          const style = styles["group:" + g];
          const Icon = chosenIcon(style);
          return <button key={g} data-color={style?.color ?? color} type="button" className="host-folder" aria-pressed={g === group}
          onClick={() => select(g === group ? "" : g)}>
          {Icon ? <Icon size={32}/> : <svg width="38" height="32" viewBox="0 0 38 32" aria-hidden="true">
            <path fill="currentColor" d="M0 6Q0 2 4 2H13L18 6H34Q38 6 38 10V25Q38 30 34 30H4Q0 30 0 26Z" />
            <path fill="white" opacity=".23" d="M0 14Q0 10 4 10H34Q38 10 38 14V26Q38 30 34 30H4Q0 30 0 26Z" />
            <path stroke="white" opacity=".55" d="M3 10H35" />
          </svg>}
          <span><b>{g}</b><small>{groups.get(g)} {groups.get(g) === 1 ? "host" : "hosts"}</small></span>
        </button>})}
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
          const style = styles["host:" + h.id];
          const Icon = chosenIcon(style) ?? hostIcon(h.name);
          const address = h.username + "@" + h.host + (h.port === 22 ? "" : ":" + h.port);
          return <article className="host-tile" key={h.id} data-color={style?.color ?? colors.get(h.id)}>
            <button type="button" className="host-connect"
              onClick={event => connect(h.id, undefined, connectionFrom(event.currentTarget))}>
              <span className="host-symbol"><Icon size={21} />{connected.has(h.id) && <i role="img" aria-label="Connected" />}</span>
              <span><b>{h.name}</b>{h.production && <strong className="prod-badge">PROD</strong>}<small>{address}</small></span>
              {layout === "list" && <small>{h.group}</small>}
            </button>
            <Favorite host={h}/>
            <EditConnectionButton plain name={h.name} onClick={() => openDialog({ mode: "edit", host: h })} />
          </article>;
        })}
      </div>
      {!visible.length && !hostsError && <p className="library-empty">{!hosts.length ? "Create your first host to get started." :
        !term && !group && filter === "connected" ? "No connected hosts." : !term && !group && filter==="favorites" ? "Star a host to keep it at the top of Welcome." : !term && !group && filter === "recent" ? "No recent hosts." : "No matching hosts."}</p>}
    </section>
  </>;
}
