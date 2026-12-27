import { AppButton } from "./AppButton";
import { useState } from "react";
import { noNotifications, setNotifications, testNotification, useNotifications } from "../notifications";
import { errorMessage } from "../errors";
import "./desktopAlerts.css";

export default function DesktopAlerts({ host }: { host: string }) {
  const choices = useNotifications(s => s.hosts[host] ?? noNotifications);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  async function change(task: () => Promise<void>, message = "") {
    setBusy(true);
    setFeedback("");
    try {
      await task();
      setFeedback(message);
    } catch (e) {
      setFeedback(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return <section className="op-card desktop-alerts" aria-label="Desktop notifications">
    <div className="op-line">
      <div>
        <b>Desktop notifications</b>
        <small>For this host on this device. The server name can appear on your lock screen.</small>
      </div>
      <AppButton className="btn-ghost" disabled={busy} onClick={() =>
        change(testNotification, "Test sent. If it doesn’t appear, check your system notification settings.")}>Send test</AppButton>
    </div>
    <div className="desktop-alert-options">
      {(["threshold", "disconnect"] as const).map(kind =>
        <label key={kind}><input type="checkbox" checked={choices[kind]} disabled={busy}
          onChange={() => change(() => setNotifications(host, { ...choices, [kind]: !choices[kind] }))} />
          {kind === "threshold" ? "Resource thresholds" : "Unexpected disconnects"}
        </label>)}
    </div>
    {feedback && <small role="status">{feedback}</small>}
  </section>;
}
