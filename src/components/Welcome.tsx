import { useState } from "react";
import { ArrowRight, ArrowUpRight, FileInput, LayoutGrid, Plus, Search, Server, SquareTerminal, Star, Terminal } from "lucide-react";
import { useStore } from "../store";
import { quickProfile } from "../quick";
import { favorite, useFavorites } from "../favorites";
import { useShortcutLabel } from "../shortcuts";
import { readRecent } from "./Sidebar";
import { connectionFrom } from "./connectionSweep";
import { openSearch } from "./openSearch";
import { AppButton } from "./AppButton";
import { EditConnectionButton, workspaceSummary } from "./Library";
import { GlassButton } from "./liquid-glass/glass-button";
import { GlassInput } from "./liquid-glass/glass-input";
import { SessionRecovery } from "./Recovery";
import { HostMark, hostIcon } from "./ProfileStyle";
import logo from "../assets/logo.png";
import type { Host } from "../types";

export function Favorite({ host }: { host: Host }) {
  const on = useFavorites(s => s.ids.includes(host.id));
  const label = (on ? "Unfavorite " : "Favorite ") + host.name;
  return <button type="button" className="icon-btn favorite" aria-label={label} title={label} aria-pressed={on}
    onClick={() => { if (!favorite(host.id, !on)) useStore.getState().showToast("Could not save favorites on this device."); }}>
    <Star size={16} fill={on ? "currentColor" : "none"} />
  </button>;
}

const brand = <header className="welcome-brand">
  <img src={logo} alt="" />
  <h1>The Only SSH</h1>
  <svg aria-hidden="true" viewBox="0 0 540 112" preserveAspectRatio="none" fill="none">
    <defs>
      <linearGradient id="signal">
        <stop stopColor="#3186fa" stopOpacity="0" />
        <stop offset=".35" stopColor="#3186fa" />
        <stop offset=".72" stopColor="#26b5cf" />
        <stop offset="1" stopColor="#54d7ae" stopOpacity="0" />
      </linearGradient>
    </defs>
    <g stroke="url(#signal)" strokeWidth=".85">
      {Array.from({ length: 24 }, (_, i) => <path key={i}
        d={`M0 ${62 + i * .9} C90 ${60 + i}, ${93 + i * 2} ${6 + i * 4}, ${180 + i * 3} ${48 + i * 1.65}
          S${292 + i * 3} ${-35 + i * 4.8}, ${390 + i * 3} ${34 + i * 1.8} S505 ${74 - i * .8}, 540 48`} />)}
    </g>
  </svg>
</header>;

function QuickConnect() {
  const openDialog = useStore(s => s.openDialog);
  const [input, setInput] = useState("");
  const [invalid, setInvalid] = useState(false);
  return <form className="quick glass-ui" onSubmit={event => {
    event.preventDefault();
    const host = quickProfile(input);
    if (!host && input.trim()) {
      setInvalid(true);
      return;
    }
    openDialog({ mode: "new", quick: true, host });
  }}>
    <GlassInput size="lg" start={<Terminal />} className="destination" aria-label="Quick Connect destination"
      aria-invalid={invalid} aria-describedby={invalid ? "destination-error" : undefined}
      placeholder="user@host:port or ssh -p 2222 user@host" autoComplete="off" spellCheck={false}
      value={input} onValueChange={value => { setInput(value); setInvalid(false); }} />
    <GlassButton type="submit" size="lg" material="tinted" className="quick-submit" icon={<ArrowRight />}>
      Quick Connect
    </GlassButton>
    {invalid && <div id="destination-error" role="alert" className="welcome-error">
      Use user@host, user@[IPv6]:port or ssh -p 2222 user@host. Commands and other flags are unsupported.
    </div>}
  </form>;
}

function QuickActions() {
  const { openDialog, connect } = useStore();
  const palette = useShortcutLabel("palette");
  return <section className="quick-actions">
    <h2>Quick actions</h2>
    <AppButton quiet onClick={() => openDialog({ mode: "new", host: null })}>
      <Plus />New Connection
    </AppButton>
    <AppButton quiet onClick={() => connect("@local", undefined, { reuse: false })}>
      <SquareTerminal />Local Terminal
    </AppButton>
    <AppButton quiet onClick={() => openDialog({ mode: "new", host: null, importConfig: true })}>
      <FileInput />Import SSH Config
    </AppButton>
    <AppButton quiet className="welcome-tip" aria-label="Search hosts and commands" onClick={e => openSearch(e.currentTarget)}>
      <Search />Search{palette && <kbd>{palette}</kbd>}
    </AppButton>
  </section>;
}

function HostList() {
  const { hosts, hostsError, openDialog, showLibrary, connect } = useStore();
  const ids = useFavorites(s => s.ids);
  const [recent] = useState(readRecent);
  const byId = new Map(hosts.map(h => [h.id, h]));
  const ordered = Array.from(new Set([...ids, ...recent, ...byId.keys()])).flatMap(id => byId.get(id) ?? []);
  const title = ids.some(id => byId.has(id)) ? "Favorites & recent" : recent.some(id => byId.has(id)) ? "Recent & saved" : "Saved hosts";
  return <section className="welcome-group">
    <div className="welcome-group-title">
      <h2>{title}</h2>
      {!!hosts.length && <button aria-label={`View all hosts (${hosts.length})`} onClick={() => showLibrary("hosts")}>
        View all hosts <ArrowUpRight size={15} />
      </button>}
    </div>
    {hostsError && <div role="alert" className="welcome-error">{hostsError}</div>}
    {!hosts.length && !hostsError && <div className="welcome-empty">
      <Server size={22} />
      <div><b>No saved hosts yet</b>
        <p>Use New Connection to save a host, or Quick Connect for a one-time session.</p>
      </div>
    </div>}
    {ordered.slice(0, 6).map(h => {
      const address = h.username + "@" + (h.host.includes(":") ? "[" + h.host + "]" : h.host) + (h.port === 22 ? "" : ":" + h.port);
      return <div className="host-entry" key={h.id}>
        <button type="button" className="welcome-host" title={address}
          onClick={e => connect(h.id, undefined, connectionFrom(e.currentTarget))}>
          <HostMark id={h.id} fallback={hostIcon(h.name)} size={20} />
          <span className="welcome-info">
            <span className="welcome-host-name">{h.name}</span>
            <span className="welcome-host-addr">{address}</span>
          </span>
          {h.production && <strong className="prod-badge">PROD</strong>}
          <small>{h.group}</small>
        </button>
        <Favorite host={h} />
        <EditConnectionButton plain name={h.name} onClick={() => openDialog({ mode: "edit", host: h })} />
      </div>;
    })}
  </section>;
}

export default function Welcome() {
  const { workspaces, restore } = useStore();
  return <main className="welcome">
    <div className="launch">
      {brand}
      <QuickConnect />
      <SessionRecovery />
      <div className="welcome-columns">
        <div>
          <HostList />
          {!!workspaces.length && <section className="welcome-group">
            <h2>Workspaces</h2>
            {workspaces.map(w => <button type="button" key={w.id} className="welcome-host"
              onClick={e => restore(w, connectionFrom(e.currentTarget))}>
              <LayoutGrid size={18} /><span className="welcome-host-name">{w.name}</span>
              <small>{workspaceSummary(w)}</small>
            </button>)}
          </section>}
        </div>
        <QuickActions />
      </div>
    </div>
  </main>;
}
