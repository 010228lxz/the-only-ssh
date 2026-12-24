import { useStore } from "../store";
import { fmtSize } from "../util";

export default function StatusBar() {
  const { sessions, activeId, transfers, monitor } = useStore();
  const active = sessions.find((s) => s.id === activeId) ?? null;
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
            active.local ? <span>Local shell</span> : <span>Connected · {active.latency} ms</span>
          ) : (
            <span>Disconnected</span>
          )
        ) : (
          <span>Not connected</span>
        )}
        {mon?.stats && active?.connected && (
          <span className="sb-cpu">CPU {mon.stats.cpu.toFixed(0)}%</span>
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
      <div className="sb-right">UTF-8 · xterm-256color</div>
    </div>
  );
}