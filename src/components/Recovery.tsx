import { History, X } from "lucide-react";
import { available, forgetSession, rememberLayout, useRecovery } from "../recovery";
import { useStore } from "../store";
import { workspaceSummary } from "./Library";
import { useDrafts, draftScope } from "../drafts";
import "./recovery.css";

export function RecoverySetting() {
  const enabled = useRecovery(s => s.enabled);
  return <label className="recovery-setting">
    <input type="checkbox" checked={enabled} onChange={e => rememberLayout(e.target.checked)} />
    <span>Remember session layout
      <small>Save hosts, tabs, splits and folder paths on this device. Choose whether to reconnect at startup. Turning this off clears the saved layout.</small>
    </span>
  </label>;
}

export function SessionRecovery() {
  const previous = useRecovery(s => s.previous);
  const hosts = useStore(s => s.hosts);
  const restore = useStore(s => s.restore);
  const drafts = useDrafts(s => s.items);
  const ok = previous && available(previous, hosts);
  const targets = hosts.filter(h => drafts.some(d => d.scope && d.scope === draftScope(h, hosts)));
  return <>
    {previous && <div className="resume-layout">
      <History size={21} />
      <button disabled={!ok} onClick={() => restore(previous)}
        title={previous.panes.map(p => p.hostId === "@local" ? "Local Terminal" : hosts.find(h => h.id === p.hostId)?.name ?? "Unavailable").join(" · ")}>
        Restore session
        <small>{ok ? workspaceSummary(previous) : "A saved host or jump route is unavailable or has changed."}</small>
      </button>
      <button className="icon-btn" aria-label="Forget previous session" title="Forget previous session" onClick={forgetSession}><X size={17}/></button>
    </div>}
    {!!drafts.length && <div className="resume-drafts">
      {targets.length ? `Local drafts for ${targets.map(h => h.name).join(", ")}. Connect and open SFTP → Local drafts, or review them offline in Settings → Connections.`
        : "Review saved drafts offline in Settings → Connections."}
    </div>}
  </>;
}
