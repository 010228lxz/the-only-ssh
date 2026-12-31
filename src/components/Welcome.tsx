import { HostMark } from "./ProfileStyle";
import {useState} from "react";
import {ArrowRight, FileInput, LayoutGrid, Plus, Search, Server, SquareTerminal, Star} from "lucide-react";
import {useStore} from "../store";
import { GlassInput } from "./liquid-glass/glass-input";
import {quickProfile} from "../quick";
import {favorite,useFavorites} from "../favorites";
import {useShortcutLabel} from "../shortcuts";
import {readRecent} from "./Sidebar";
import {connectionFrom} from "./connectionSweep";
import {openSearch} from "./openSearch";
import {AppButton} from "./AppButton";
import {EditConnectionButton} from "./Library";
import {GlassButton} from "./liquid-glass/glass-button";
import {SessionRecovery} from "./Recovery";
import logo from "../assets/logo.png";
import type {Host} from "../types";

export function Favorite({host}:{host:Host}) {
  const on=useFavorites(s=>s.ids.includes(host.id));
  const label=(on?"Unfavorite ":"Favorite ")+host.name;
  return <button type="button" className="icon-btn favorite" aria-label={label} title={label} aria-pressed={on}
    onClick={()=>{if(!favorite(host.id,!on)) useStore.getState().showToast("Could not save favorites on this device.");}}>
    <Star size={16} fill={on?"currentColor":"none"}/>
  </button>;
}

export default function Welcome() {
  const {hosts,hostsError,workspaces,restore,openDialog,showLibrary,connect}=useStore();
  const ids=useFavorites(s=>s.ids);
  const palette=useShortcutLabel("palette");
  const [recent]=useState(readRecent);
  const [input,setInput]=useState("");
  const [invalid,setInvalid]=useState(false);
  const byId=new Map(hosts.map(h=>[h.id,h]));
  const ordered=Array.from(new Set([...ids,...recent,...byId.keys()])).flatMap(id=>byId.get(id)??[]);
  return <div className="welcome launch">
    <header className="welcome-brand">
      <img className="welcome-logo-img" src={logo} alt=""/>
      <div className="welcome-title">The Only SSH</div>
      <div className="welcome-sub">Terminals, remote files and server monitoring</div>
    </header>
    <form className="quick glass-ui" onSubmit={event=>{
      event.preventDefault();
      const host=quickProfile(input);
      if(!host && input.trim()){setInvalid(true);return;}
      openDialog({mode:"new",quick:true,host});
    }}>
      <GlassInput start={<SquareTerminal size={20}/>} className="destination" aria-label="Quick Connect destination" aria-invalid={invalid} placeholder="user@host:port or ssh -p 2222 user@host"
        autoComplete="off" spellCheck={false} value={input} onValueChange={value=>{setInput(value);setInvalid(false);}}/>
      <GlassButton type="submit" size="md" surface="hybrid" icon={<ArrowRight/>}>Quick Connect</GlassButton>
    </form>
    {invalid && <div role="alert" className="welcome-error">Use user@host, user@[IPv6]:port or ssh -p 2222 user@host. Commands and other flags are unsupported.</div>}
    <div className="start-actions glass-ui">
      <GlassButton size="md" icon={<Plus/>} iconPosition="start" onClick={()=>openDialog({mode:"new",host:null})}>New Connection</GlassButton>
      <GlassButton size="md" icon={<FileInput/>} iconPosition="start" onClick={()=>openDialog({mode:"new",host:null,importConfig:true})}>Import SSH Config</GlassButton>
      <GlassButton size="md" icon={<SquareTerminal/>} iconPosition="start" onClick={()=>connect("@local",undefined,{reuse:false})}>Local Terminal</GlassButton>
    </div>
    <SessionRecovery/>
    {hostsError && <div role="alert" className="welcome-error">{hostsError}</div>}
    {!!hosts.length && <section className="welcome-group">
      <div className="welcome-group-title">{hosts.some(h=>ids.includes(h.id))?"Favorites & recent":recent.some(id=>byId.has(id))?"Recent & saved":"Saved hosts"}
        <button onClick={()=>showLibrary("hosts")}>View all hosts ({hosts.length})</button></div>
      {ordered.slice(0,6).map(h=>{
        const address=h.username+"@"+(h.host.includes(":")?"["+h.host+"]":h.host)+(h.port===22?"":":"+h.port);
        return <div className="host-entry" key={h.id}>
          <Favorite host={h}/>
          <button type="button" className="welcome-host" title={address} onClick={e=>connect(h.id,undefined,connectionFrom(e.currentTarget))}>
            <HostMark id={h.id} size={16}/>
            <span className="welcome-host-name">{h.name}</span>{h.production && <strong className="prod-badge">PROD</strong>}<small>{h.group}</small>
            <span className="welcome-host-addr">{address}</span>
          </button>
          <EditConnectionButton plain name={h.name} onClick={()=>openDialog({mode:"edit",host:h})}/>
        </div>;
      })}
    </section>}
    {!hosts.length && !hostsError && <div className="welcome-empty"><Server size={16}/> Quick Connect opens a session without saving a profile. Review the details before connecting.</div>}
    {!!workspaces.length && <section className="welcome-group"><div className="welcome-group-title">Workspaces</div>
      {workspaces.map(w=><button type="button" key={w.id} className="welcome-host" onClick={()=>restore(w)}><LayoutGrid size={15}/>
            <span className="welcome-host-name">{w.name}</span></button>)}
    </section>}
    <AppButton className="welcome-tip" onClick={e=>openSearch(e.currentTarget)}><Search size={14}/> Search hosts and commands {palette && <kbd>{palette}</kbd>}</AppButton>
  </div>;
}
