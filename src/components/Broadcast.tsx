import { AppButton } from "./AppButton";
import { useRef, useState } from "react";
import { Check, Radio, X } from "lucide-react";
import { termWrite } from "../api";
import { leaves } from "../layout";
import { useStore } from "../store";
import { sessionTitle } from "../util";
import "./broadcast.css";

type Target = { id: string; title: string; address: string; location: string };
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
      const host = hosts.find(h => h.id === s.hostId);
      if (!host) return [];
      const address = host.host.includes(":") ? "[" + host.host + "]" : host.host;
      return [{
        id, title: sessionTitle(sessions, s),
        address: host.username + "@" + address + ":" + host.port,
        location: "Tab " + (i + 1) + (ids.length > 1 ? " · Pane " + (j + 1) : ""),
      }];
    });
  });
}

function matches(target: Target, available: Target[]) {
  return available.some(t => t.id === target.id && t.address === target.address && t.title === target.title);
}

export default function Broadcast() {
  const sessions = useStore(s => s.sessions);
  const hosts = useStore(s => s.hosts);
  const tabs = useStore(s => s.tabs);
  const close = () => useStore.getState().openTool(null);
  const [command, setCommand] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const [review, setReview] = useState<Review>();
  const [results, setResults] = useState<Map<string, boolean>>();
  const [sending, setSending] = useState(false);
  const sent = useRef(false);
  const available = destinations({ sessions, hosts, tabs });
  const selected = available.filter(t => selection.includes(t.id));
  const changed = review?.targets.some(t => !matches(t, available));
  const invalid = unsafe.test(command);
  const targets = review?.targets ?? available;

  async function confirm() {
    if (!review || sent.current) return;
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

  return <section className="modal broadcast" role="dialog" aria-label="Broadcast command">
    <header>
      <Radio size={21} />
      <h2>{results ? "Broadcast results" : review ? "Review broadcast" : "Broadcast command"}</h2>
      <AppButton className="icon-btn" title="Close broadcast" onClick={close}><X size={18} /></AppButton>
    </header>
    {review ? <pre dir="ltr">{review.text}</pre> : <label>Command
      <textarea aria-label="Command" autoFocus spellCheck={false} placeholder="uptime"
        autoCapitalize="off" autoCorrect="off" value={command} onChange={e => setCommand(e.target.value)} />
    </label>}
    {invalid && <p role="alert">Use one line without control characters or invisible formatting.</p>}
    <div className="broadcast-heading">
      <b>SSH terminals</b>
      {!review && available.length > 1 && <AppButton className="btn-ghost" onClick={() =>
        setSelection(selected.length === available.length ? [] : available.map(t => t.id))}>
        {selected.length === available.length ? "Clear selection" : "Select all"}
      </AppButton>}
    </div>
    <div className="broadcast-targets">
      {targets.map(t => <label key={t.id}>
        {!review && <input type="checkbox" aria-label={t.title + " · " + t.location}
          checked={selection.includes(t.id)} onChange={e => setSelection(e.target.checked ?
            [...selection, t.id] : selection.filter(id => id !== t.id))} />}
        <span><strong>{t.title}</strong><small>{t.address}</small></span>
        <small>{t.location}</small>
        {results ? results.get(t.id) ? <span className="sent"><Check size={16} /> Queued</span> :
          <strong className="failed">Failed</strong> :
          review && !matches(t, available) && <strong className="failed">Changed</strong>}
      </label>)}
    </div>
    {results ? <p role="status">Queued input can still be interrupted. Check each terminal for output and exit status.</p> :
      changed ? <p role="alert">A terminal changed or disconnected. Go back and review your selection again.</p> :
      <p>{review ? "This sends the command and presses Enter in each listed terminal. Check that every shell is at an empty prompt."
        : "Choose at least two connected SSH terminals. You’ll review the command before sending."}</p>}
    <footer>
      {results ? <AppButton className="btn-primary" onClick={close}>Done</AppButton> :
        review ? <>
          <AppButton className="btn-ghost" autoFocus disabled={sending} onClick={() => setReview(undefined)}>Back</AppButton>
          <AppButton className="btn-primary" disabled={sending || changed} onClick={e => {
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
