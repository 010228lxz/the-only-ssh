import { AppButton } from "./AppButton";
import { useEffect, useRef, useState } from "react";
import { Check, Radio, Square, SquareTerminal, Terminal, X } from "lucide-react";
import { actionFor, useShortcutLabel } from "../shortcuts";
import { startBroadcast, stopBroadcast, useBroadcast } from "../broadcast";
import { useDetached } from "../floating";
import { termWrite } from "../api";
import { leaves } from "../layout";
import { useStore } from "../store";
import { sessionTitle } from "../util";
import "./broadcast.css";

type Target = { production: boolean; id: string; title: string; address: string; location: string };
type Review = { text: string; targets: Target[] };

// One literal line. In particular, never send a pasted newline, hidden
// terminal escape or text-direction override before the reviewed Enter.
const unsafe = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;

function destinations({ sessions, hosts, tabs }: Pick<ReturnType<typeof useStore.getState>, "sessions" | "hosts" | "tabs">): Target[] {
  return tabs.flatMap((tab, i) => {
    const ids = leaves(tab);
    return ids.flatMap((id, j) => {
      const s = sessions.find(s => s.id === id);
      if (!s?.connected || s.local) return [];
      const host = s.temporary ?? hosts.find(h => h.id === s.hostId);
      if (!host) return [];
      const address = host.host.includes(":") ? "[" + host.host + "]" : host.host;
      return [{
        id, production: !!host.production, title: sessionTitle(sessions, s),
        address: host.username + "@" + address + ":" + host.port,
        location: "Tab " + (i + 1) + (ids.length > 1 ? " · Pane " + (j + 1) : ""),
      }];
    });
  });
}

function matches(target: Target, available: Target[]) {
  return available.some(t => t.id === target.id && t.production === target.production && t.address === target.address && t.title === target.title);
}

export default function Broadcast({ initialLive = false }: { initialLive?: boolean }) {
  const group = useBroadcast();
  const [live, setLive] = useState(initialLive || group.live);
  const shortcut = useShortcutLabel("broadcast");
  const active = useStore(s => s.activeId);
  const detached = useDetached();
  const sessions = useStore(s => s.sessions);
  const hosts = useStore(s => s.hosts);
  const tabs = useStore(s => s.tabs);
  const close = () => useStore.getState().openTool(null);
  const [command, setCommand] = useState("");
  const [selection, select] = useState<string[]>(live && active ? [active] : []);
  const [review, setReview] = useState<Review>();
  const [results, setResults] = useState<Map<string, boolean>>();
  const [sending, setSending] = useState(false);
  const sent = useRef(false);
  const available = destinations({ sessions, hosts, tabs }).filter(t => !live || !detached[t.id]);
  const selected = available.filter(t => selection.includes(t.id));
  const changed = review?.targets.some(t => !matches(t, available));
  const invalid = unsafe.test(command);
  const picking = !review && !group.live;
  const targets = group.live ? available.filter(t => group.ids.includes(t.id)) : review?.targets ?? available;

  const [approval, approve] = useState("");
  useEffect(() => {
    function reset() { approve(""); }
    window.addEventListener("blur", reset);
    return () => window.removeEventListener("blur", reset);
  }, []);
  const setSelection = (ids: string[]) => { approve(""); select(ids); };
  const scope = review?.targets ?? selected;
  const production = scope.filter(t => t.production);
  const key = JSON.stringify([live, scope]);
  const blocked = production.length > 0 && approval !== key;

  const enable = () => {
    if (blocked || !active || !selected.some(t => t.id === active) || selected.length < 2) return;
    useStore.getState().setActive(active);
    startBroadcast(selected.map(t => t.id), production.map(t => t.id));
  };

  async function confirm() {
    if (blocked || !review || sent.current) return;
    // Pin the exact reviewed session IDs. A reconnect must never inherit a
    // selection from a disconnected shell, even when the host label matches.
    const current = destinations(useStore.getState());
    if (!review.targets.every(t => matches(t, current))) return;
    sent.current = true;
    setSending(true);
    const responses = await Promise.allSettled(review.targets.map(t => termWrite(t.id, review.text + "\r")));
    const reported = new Map(review.targets.map((t, i) => [t.id, responses[i].status === "fulfilled"]));
    setResults(reported);
    setSending(false);
    const count = responses.filter(r => r.status === "fulfilled").length;
    if (useStore.getState().tool?.kind !== "broadcast") {
      useStore.getState().showToast("Command queued for " + count + " of " + responses.length + " terminals.");
    }
  }

  return <section className="modal broadcast" role="dialog" aria-label="Broadcast command"
    onKeyDown={e => {
      if (live && !group.live && actionFor(e.nativeEvent, "app") === "broadcast") {
        e.preventDefault();
        if (!e.repeat) enable();
      }
    }}>
    <header>
      <span className="broadcast-symbol"><Radio size={22} /></span>
      <h2>{group.live ? "Broadcasting live" : results ? "Broadcast results" : review ? "Review broadcast" : "Broadcast"}</h2>
      <AppButton className="icon-btn" title="Close broadcast" onClick={close}><X size={18} /></AppButton>
    </header>
    {picking && <div className="broadcast-modes" role="group" aria-label="Broadcast mode">
      <button aria-pressed={!live} onClick={() => { approve(""); setLive(false); }}><Terminal size={16} /> One command</button>
      <button aria-pressed={live} onClick={() => {
        approve(""); setLive(true);
        if (active && !selection.includes(active)) setSelection([...selection, active]);
      }}><Radio size={16} /> Live input {shortcut && <kbd>{shortcut}</kbd>}</button>
    </div>}
    {live ? <p className="broadcast-notice">
      <Radio size={17} />
      <span>{group.live ? "These terminals receive" : "Selected terminals will receive"} every keystroke and single-line paste, <strong>including passwords.</strong> {group.live ? "Stop broadcasting to change the selection." : "Check each prompt before starting."}</span>
    </p> : review ? <pre dir="ltr">{review.text}</pre> : <label className="broadcast-command">Command
      <textarea aria-label="Command" autoFocus spellCheck={false} placeholder="uptime"
        autoCapitalize="off" autoCorrect="off" value={command} onChange={e => setCommand(e.target.value)} />
    </label>}
    {!live && invalid && <p role="alert">Use one line without control characters or invisible formatting.</p>}
    <div className="broadcast-heading">
      <b>SSH terminals</b>
      <span>{picking ? selected.length + " of " + targets.length + " selected" : targets.length}</span>
      {picking && available.length > 1 && <button type="button" onClick={() =>
        setSelection(selected.length === available.length ? (live && active ? [active] : []) : available.map(t => t.id))}>
        {selected.length === available.length ? "Clear selection" : "Select all"}
      </button>}
    </div>
    <div className="broadcast-targets">
      {targets.map(t => <label key={t.id}>
        {picking ? <input type="checkbox" aria-label={t.title + " · " + t.location}
          disabled={live && active === t.id} checked={selection.includes(t.id)} onChange={e => setSelection(e.target.checked ?
            [...selection, t.id] : selection.filter(id => id !== t.id))} /> : <SquareTerminal size={18} />}
        <span className="broadcast-identity"><strong>{t.title} {t.production && <span className="prod-badge">PROD</span>}</strong><small>{t.address}</small></span>
        {live && active === t.id && <span className="broadcast-current">Focused</span>}
        <small>{t.location}</small>
        {results ? results.get(t.id) ? <span className="sent"><Check size={16} /> Queued</span> :
          <strong className="failed">Failed</strong> :
          review && !matches(t, available) && <strong className="failed">Changed</strong>}
      </label>)}
    </div>
    {group.live ? <p>Disconnecting a target stops broadcast.</p> :
      live ? <p>{!selected.some(t => t.id === active) ? "Focus an SSH terminal in this window first." :
      "The focused terminal is included. Disconnecting a target stops broadcast."}</p> : results ? <p role="status">Queued input can still be interrupted. Check each terminal for output and exit status.</p> :
      changed ? <p role="alert">A terminal changed or disconnected. Go back and review your selection again.</p> :
      <p>{review ? "This sends the command and presses Enter in each listed terminal. Check that every shell is at an empty prompt."
        : "Choose at least two connected SSH terminals. You’ll review the command before sending."}</p>}
    {!group.live && !results && (live || review) && production.length > 0 &&
      <label className="prod-confirm"><input type="checkbox" checked={!blocked}
        onChange={e => approve(e.target.checked ? key : "")}/>
        I confirm {live ? "live input" : "this command"} on {production.length} production {production.length === 1 ? "terminal" : "terminals"}.
      </label>}
    <footer>
      {group.live ? <>
        <AppButton autoFocus className="btn-ghost" onClick={close}>Back to terminal</AppButton>
        <button className="broadcast-stop" onClick={() => { stopBroadcast(true); close(); }}>
          <Square size={11} fill="currentColor" /> Stop live broadcast
        </button>
      </> : live ? <>
        <AppButton className="btn-ghost" onClick={close}>Cancel</AppButton>
        <AppButton className="btn-primary" autoFocus disabled={blocked || selected.length < 2 || !selected.some(t => t.id === active)}
          onClick={enable}>Enable for {selected.length} terminals</AppButton>
      </> : results ? <AppButton className="btn-primary" onClick={close}>Done</AppButton> :
        review ? <>
          <AppButton className="btn-ghost" autoFocus disabled={sending} onClick={() => { approve(""); setReview(undefined); }}>Back</AppButton>
          <AppButton className="btn-primary" disabled={blocked || sending || changed || group.live} onClick={e => {
            if (e.detail <= 1) void confirm();
          }}>{sending ? "Sending…" : "Send to " + targets.length + " terminals"}</AppButton>
        </> : <>
          <AppButton className="btn-ghost" onClick={close}>Cancel</AppButton>
          <AppButton className="btn-primary" disabled={!command.trim() || invalid || selected.length < 2}
            onClick={() => setReview({ text: command, targets: selected })}>Review command</AppButton>
        </>}
    </footer>
  </section>;
}
