import { AppButton } from "./AppButton";
import { useStore } from "../store";
import { Signal, Activity, Pencil } from "lucide-react";
import { fmtSize } from "../util";

export default function StatusBar() {
  const { sessions, activeId, transfers, monitor, hosts, sideMode, sidebar, openDialog } = useStore();
  const active = sessions.find((s) => s.id === activeId) ?? null;
  const host = hosts.find(h => h.id === active?.hostId);
  const mon = active ? monitor[active.hostId] : undefined;
  const running = transfers.filter((t) => !t.done);
  const failed = transfers.filter((t) => t.done && t.error && t.errorKind !== "cancelled");
  const shown = running[0] ?? failed[0] ?? null;

  return (
    <div className="statusbar">
      <div className="sb-left">
        <span className={`dot ${active?.connected ? "on" : ""}`} />
        {active ? (
          active.connected ? (
            active.local ? <span>Local shell</span> : <>
              <span className="status-connected">Connected</span>
              {(active.temporary ?? host)?.production && <strong className="prod-badge">PROD</strong> }
              {active.temporary && <span className="status-address" title="Temporary session">
                {active.temporary.username}@{active.temporary.host} · {active.temporary.port}
              </span>}
              {host && <AppButton className="status-address" title="Edit current connection"
                aria-label={`Edit current connection ${host.name}`} onClick={() => openDialog({ mode: "edit", host })}>
                <span title={host.username + "@" + host.host + " · " + host.port}>{host.username}@{host.host} · {host.port}</span><Pencil size={14} />
              </AppButton>}
              <span className="status-latency"><Signal size={17} />{active.latency} ms</span>
            </>
          ) : (
            <span>Disconnected</span>
          )
        ) : (
          <span>Not connected</span>
        )}

      </div>
      <div className="sb-mid">
        {shown && (
          <div className={`sb-transfer ${shown.error ? "error" : ""}`}>
            <span className="sb-transfer-name">
              {shown.error
                ? `Transfer failed: ${shown.name} (${shown.error})`
                : `${shown.kind === "upload" ? "Uploading" : "Downloading"} ${shown.name}`}
            </span>
            {!shown.error && (
              <>
                <div className="sb-progress">
                  <div
                    className="sb-progress-fill"
                    style={{
                      width: shown.total
                        ? `${Math.min(100, (shown.transferred / shown.total) * 100)}%`
                        : "30%",
                    }}
                  />
                </div>
                <span className="sb-transfer-size">
                  {fmtSize(shown.transferred)}{shown.total ? ` / ${fmtSize(shown.total)}` : ""}
                </span>
                {shown.speed > 0 && <span className="sb-speed">{fmtSize(shown.speed)}/s</span>}
              </>
            )}
          </div>
        )}
      </div>
      {!shown && mon?.stats && active?.connected && (!sidebar || sideMode !== "monitor") && (
        <div className="status-usage">
          <Activity size={17} /> CPU <b>{mon.stats.cpu.toFixed(0)}%</b>
          {mon.stats.mem_total > 0 && <>Memory <b>{Math.round(mon.stats.mem_used / mon.stats.mem_total * 100)}%</b></>}
        </div>
      )}
      <div className="sb-right">UTF-8　xterm-256color</div>
    </div>
  );
}
