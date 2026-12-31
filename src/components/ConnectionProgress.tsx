import { useEffect, useState } from "react";
import { useStore } from "../store";
import { GlassSlideToConfirm } from "./liquid-glass/glass-slide-to-confirm";
import "./ConnectionProgress.css";

export function ConnectionProgress() {
  const { connecting, restoring, hosts, stopWaiting } = useStore();
  const [done, setDone] = useState(false);
  const signal = connecting?.progress.connected;
  useEffect(() => {
    let active = true;
    signal?.then(() => { if (active) setDone(true); });
    return () => { active = false; };
  }, [signal]);
  if (!connecting) return null;

  const host = hosts.find(h => h.id === connecting.hostId);
  const name = host?.name || (connecting.hostId === "@local" ? "Local Terminal" : "SSH session");
  const count = restoring?.workspace.panes.length ?? 0;
  const detail = restoring && count > 1
    ? `${restoring.workspace.name} · ${restoring.opened.length + 1} of ${count}`
    : host ? `${host.username}@${host.host}:${host.port}` : null;

  const origin = connecting.origin;
  return <div className="modal-mask connecting" data-returning={done && origin ? "" : undefined}
    style={origin && { "--launch-x": origin.x + "px", "--launch-y": origin.y + "px" } as React.CSSProperties}>
    <section className="connection-progress" role="dialog" aria-modal="true" aria-labelledby="progress-host">
      <h2 id="progress-host">{name}</h2>
      {detail && <p>{detail}</p>}
      <span className="progress-reader" role="status">{done ? "Connected" : "Connecting"} · {name}</span>
      <div className="glass-ui progress-slide" inert aria-hidden="true">
        <GlassSlideToConfirm autoStart size="xl" hint={false} pendingLabel="Connecting" successLabel="Connected"
          onConfirm={() => connecting.progress.connected}>Connecting</GlassSlideToConfirm>
      </div>
      {!done && <div className="stop-note">Stopping discards this attempt, even if the server responds later.</div>}
      <button type="button" autoFocus disabled={done} onClick={stopWaiting}>Stop Waiting</button>
    </section>
  </div>;
}
