import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { errorMessage } from "../errors";
import { useStore } from "../store";
import { directTransfer, retryTarget } from "../transferRecovery";
import type { Transfer } from "../types";

export function TransferDetails({ transfer: t, close }: { transfer: Transfer; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const route = t.route;
  const target = route && retryTarget(route);
  const failed = t.done && t.error && t.errorKind !== "cancelled";
  if (!route && !t.skippedTotal) return null;

  async function retry() {
    if (!route || !target || busy || !failed) return;
    const current = retryTarget(route);
    if (!current || current.sid !== target.sid || current.production !== target.production) return;
    setBusy(true);
    try {
      await directTransfer(t.kind, current.sid, route.local, route.remote, "fail");
      useStore.setState(s => ({ transfers: s.transfers.filter(x => x.taskId !== t.taskId) }));
      close();
    } catch (err) {
      useStore.getState().showToast(errorMessage(err));
      setBusy(false);
    }
  }

  return <details className="tx-details">
    <summary>{failed && route ? "Review and retry" : "Details"}{route && " · " + route.address}</summary>
    {route && <>
      {(target?.production ?? route.production) && <strong className="prod-badge">PROD</strong>}
      <div>Local <bdi>{route.local}</bdi></div>
      <div>Remote <bdi>{route.remote}</bdi></div>
      <button className="tx-copy" onClick={async () => {
        try {
          await invoke("plugin:clipboard-manager|write_text", { text: route.local });
          useStore.getState().showToast("Local path copied");
        } catch (error) {
          useStore.getState().showToast(errorMessage(error));
        }
      }}>Copy local path</button>
      {failed && (target ? <button disabled={busy} onClick={retry}>
        {busy ? "Starting…" : "Retry " + t.kind}
      </button> : <p>{route.temporary ? "The original temporary session is required." :
        "Reconnect to the original host and route with a single active session to retry."}</p>)}
    </>}
    {t.skipped?.map((path, i) => <div key={i}>Skipped <bdi>{path}</bdi></div>)}
    {!!t.skippedTotal && t.skippedTotal > (t.skipped?.length ?? 0) && <div>{t.skippedTotal} skipped in total</div>}
  </details>;
}
