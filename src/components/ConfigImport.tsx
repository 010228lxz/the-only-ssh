import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Search } from "lucide-react";
import { useStore } from "../store";
import type { Host, SshConfigEntry, SshConfigWarning } from "../types";
import { hostFromConfig, hostIdentity } from "../util";
import { errorMessage } from "../errors";
import { AppButton } from "./AppButton";
import { GlassButton } from "./liquid-glass/glass-button";
import { GlassSelect } from "./liquid-glass/glass-select";
import "./configImport.css";

function resolve(e: SshConfigEntry, hosts: Host[], group: string) {
  const ids: string[] = [];
  if (e.proxy_jump && e.proxy_jump.toLowerCase() !== "none") {
    for (const ref of e.proxy_jump.split(",")) {
      const matches = hosts.filter(h => h.name === ref.trim());
      if (matches.length !== 1) return null;
      const hop = matches[0];
      if (!ids.length) ids.push(...(hop.jump_ids ?? []));
      if (hop.jump_ids?.length && ids.join(",") !== hop.jump_ids.join(",")) return null;
      if (ids.includes(hop.id) || ids.length >= 4) return null;
      ids.push(hop.id);
    }
  }
  return { ...hostFromConfig(e, group), jump_ids: ids };
}

function fieldIssue(entry: SshConfigEntry) {
  if (!entry.host_name.trim()) return "Address required";
  if (!entry.user?.trim()) return "Username required";
  if (!Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535) return "Invalid port";
  if (entry.identity_file != null && !entry.identity_file.trim()) return "Key path required";
  return null;
}

// Preview dependencies in save order. Temporary IDs never leave this function.
function plan(entries: SshConfigEntry[], hosts: Host[], group: string) {
  const available = [...hosts];
  const identities = new Set(hosts.map(hostIdentity));
  const ready: SshConfigEntry[] = [];
  const existing = new Set<SshConfigEntry>();
  // Invalid profiles cannot serve as gateways for other entries.
  const blocked = new Set(entries.filter(fieldIssue));
  let pending = entries.filter(entry => !blocked.has(entry));
  while (pending.length) {
    const deferred: SshConfigEntry[] = [];
    for (const entry of pending) {
      const profile = resolve(entry, available, group);
      if (!profile) deferred.push(entry);
      else if (identities.has(hostIdentity(profile))) existing.add(entry);
      else {
        ready.push(entry);
        identities.add(hostIdentity(profile));
        available.push({ ...profile, id: "preview-" + ready.length });
      }
    }
    if (deferred.length === pending.length) break;
    pending = deferred;
  }
  for (const entry of pending) blocked.add(entry);
  return { ready, existing, blocked };
}

type Props = {
  entries: SshConfigEntry[];
  warnings: SshConfigWarning[];
  back: () => void;
  pick: (profile: Host) => void;
  dirty: boolean;
};

export function ConfigImport({ entries, warnings, back, pick, dirty }: Props) {
  const { hosts, saveHost } = useStore();
  const [group, setGroup] = useState("SSH Config");
  const [query, setQuery] = useState("");
  const [selected, select] = useState(new Set<SshConfigEntry>());
  const [replace, setReplace] = useState<SshConfigEntry>();
  const [progress, setProgress] = useState("");
  const imported = useRef<string[]>([]);
  const [addedEntries, setAdded] = useState(new Set<SshConfigEntry>());
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const busy = !!progress;
  const all = useMemo(() => plan(entries, hosts, group), [entries, hosts, group]);
  const choices = useMemo(() => all.ready.filter(e => selected.has(e)), [all, selected]);
  const batch = useMemo(() => plan(choices, hosts, group), [choices, hosts, group]);
  const shown = entries.filter(e => [e.alias, e.host_name, e.user, e.proxy_jump].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const filtered = shown.filter(e => !all.existing.has(e) && !all.blocked.has(e));
  const checked = filtered.filter(e => selected.has(e)).length;
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = checked > 0 && checked < filtered.length;
  }, [checked, filtered.length]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || busy ||
          document.querySelector('[role="combobox"][aria-expanded="true"]')) return;
      if (replace) setReplace(undefined);
      else if (query) setQuery("");
      else back();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [back, busy, query, replace]);

  function toggle(items: SshConfigEntry[], on: boolean) {
    const next = new Set(selected);
    for (const e of items) {
      if (on) next.add(e);
      else next.delete(e);
    }
    select(next);
    setResult("");
    setError("");
    setReplace(undefined);
  }

  async function save() {
    if (busy || !batch.ready.length || batch.blocked.size) return;
    setError("");
    setResult("");
    setReplace(undefined);
    let added = 0;
    try {
      for (const e of batch.ready) {
        setProgress(`Importing ${added + 1} of ${batch.ready.length}…`);
        const current = useStore.getState().hosts;
        const profile = resolve(e, current, group);
        if (!profile) throw new Error(`Check the jump host for ${e.alias}.`);
        if (current.some(h => hostIdentity(h) === hostIdentity(profile))) continue;
        const saved=await saveHost(profile);
        imported.current.push(saved.id);
        setAdded(previous => new Set(previous).add(e));
        added++;
      }
      select(new Set());
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setProgress("");
      setResult(`${added} imported into ${group} · ${all.existing.size} previously saved · ${all.blocked.size} blocked`);
    }
  }

  return <div className="modal-mask connection-mask">
    <section className="modal liquid-surface connection-sheet config-picker" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <header className="connection-heading">
        <AppButton className="glass-close" title="Back to connection" disabled={busy} onClick={back}><ArrowLeft size={18}/></AppButton>
        <div><h2 id="import-title">Import SSH config</h2><p>~/.ssh/config</p></div>
        <span>{all.ready.length} available · {all.existing.size} saved · {all.blocked.size} blocked</span>
      </header>
      <div className="config-search">
        <Search size={17}/>
        <input type="search" autoFocus placeholder="Search aliases, addresses or jump hosts" aria-label="Search SSH config"
          value={query} onChange={e => { setQuery(e.target.value); setReplace(undefined); }}/>
      </div>
      <label className="config-all">
        <input type="checkbox" ref={selectAll} disabled={!filtered.length || busy}
          checked={!!filtered.length && checked === filtered.length} onChange={e => toggle(filtered, e.target.checked)}/>
        Select {query ? "matching" : "available"} hosts ({filtered.length})
        <span>{choices.length} selected{choices.length > checked && ` · ${choices.length - checked} hidden`}</span>
      </label>
      <div className="config-rows">
        {!!warnings.length && <details><summary>Config warnings ({warnings.length})</summary>
          {warnings.map((w,i) => <p key={i}>{w.file}{w.line ? ` · Line ${w.line}` : ""} — {w.message}</p>)}
        </details>}
        {!shown.length && <p>{entries.length ? "No matching hosts" : "No host entries found"}</p>}
        {shown.map(e => {
          const blocked = all.blocked.has(e);
          const duplicate = all.existing.has(e);
          const profile = resolve(e, hosts, group);
          const issue = fieldIssue(e);
          const address = `${e.user?.trim() ? e.user + "@" : ""}${e.host_name}${e.port === 22 ? "" : ":" + e.port}`;
          return <div className="config-row" key={e.alias}>
            <label>
              <input type="checkbox" aria-label={e.alias} disabled={busy || blocked || duplicate}
                checked={!duplicate && !blocked && selected.has(e)} onChange={event => toggle([e], event.target.checked)}/>
              <span><strong title={e.alias}>{e.alias}</strong><small title={address}>{address}</small></span>
            </label>
            {blocked && !issue ? <span className="config-issue">Check jump host · {e.proxy_jump}</span> : <>
              {issue ? <span className="config-issue">{issue}</span> : <small>{addedEntries.has(e) ? "Imported" : duplicate ? "Duplicate" : e.identity_file ? "Private key" : "Password"}</small>}
              {profile ? <AppButton quiet className="config-use" aria-label={"Use " + e.alias + " in form"} disabled={busy}
                onClick={() => dirty ? setReplace(e) : pick(profile)}>Use in form <ChevronRight size={14}/></AppButton>
                : <small className="config-issue">Requires {e.proxy_jump}</small>}
            </>}
          </div>;
        })}
      </div>
      <footer className="connection-footer glass-ui">
        {error && <div role="alert" className="form-error">{error}</div>}
        {result && <p role="status">{result}</p>}
        {!!batch.blocked.size && <p role="alert">Also select the required jump hosts · {[...new Set([...batch.blocked].map(e => e.proxy_jump))].join(", ")}</p>}
        {replace ? <div className="connection-actions">
          <span>Replace this draft with {replace.alias} and clear the entered secret?</span>
          <GlassButton onClick={() => setReplace(undefined)}>Cancel</GlassButton>
          <GlassButton material="tinted" onClick={() => { const p = resolve(replace, hosts, group); if (p) pick(p); }}>Replace draft</GlassButton>
        </div> : <div className="connection-actions">
          {!result && <GlassSelect label="Destination group" className="config-destination" value={group} disabled={busy}
            options={[...new Set(["SSH Config", ...hosts.map(h => h.group)])].map(value => ({ value, label: value }))}
            onValueChange={value => { if (value) setGroup(value); }}/>}
          {!!result && !!imported.current.length && !dirty && <GlassButton material="tinted" onClick={()=>{
            const state=useStore.getState();
            state.closeDialog();
            state.showLibrary("hosts");
            useStore.setState({imported:imported.current.slice()});
          }}>View imported hosts</GlassButton>}
          <GlassButton disabled={busy} className={result && !error ? "config-done" : ""} material={result && !error && dirty ? "tinted" : "clear"} onClick={back}>{result ? "Done" : "Back"}</GlassButton>
          {(!result || error) &&
          <GlassButton material="tinted" className="connection-primary" disabled={busy || !choices.length || !!batch.blocked.size}
            onClick={save}>{progress || (choices.length ? `Import selected (${choices.length})` : "Import selected")}</GlassButton>}
        </div>}
      </footer>
    </section>
  </div>;
}
