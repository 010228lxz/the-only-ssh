import { AppButton } from "./AppButton";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../store";

function KeyRow({ label, type, fingerprint }: { label: string; type: string | null; fingerprint: string | null }) {
  return (
    <div className="hk-row">
      <div className="hk-label">
        {label}
        {type && <span className="hk-type">{type}</span>}
      </div>
      <div className="hk-fp mono">{fingerprint || "unknown"}</div>
    </div>
  );
}

/**
 * Shown when the server presents a host key we have never seen (first connection) or a key that
 * differs from the saved one. It stays open until the user decides; nothing is trusted silently.
 */
export default function HostKeyDialog() {
  const { hostKey, confirmHostKey, cancelHostKey } = useStore();

  useEffect(() => {
    if (!hostKey) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancelHostKey();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hostKey, cancelHostKey]);

  if (!hostKey) return null;
  const changed = hostKey.kind === "changed";

  return createPortal(
    <div className="modal-mask">
      <div className={`modal hostkey-modal ${changed ? "danger" : ""}`}>
        <div className="modal-title">{changed ? "Host key changed" : "Trust this host?"}</div>
        {hostKey.options.acceptFor && hostKey.options.acceptFor !== hostKey.hostId && <b>Jump host · {hostKey.hostName}</b>}
        <div className="modal-sub">
          {changed ? (
            <>
              The host key of <b>{hostKey.address}</b> is different from the one saved earlier. This happens after a
              server is reinstalled, but it can also mean that someone is intercepting the connection. Ask the
              server&apos;s administrator to confirm the new fingerprint before you replace the saved key.
            </>
          ) : (
            <>
              The authenticity of <b>{hostKey.address}</b> can&apos;t be established yet. Compare this fingerprint with
              the one the server reports (for example with <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>)
              before you trust it.
            </>
          )}
        </div>
        {changed && (
          <KeyRow label="Saved key" type={hostKey.knownKeyType} fingerprint={hostKey.knownFingerprint} />
        )}
        <KeyRow label={changed ? "New key" : "Server key"} type={hostKey.keyType} fingerprint={hostKey.fingerprint} />
        <div className="modal-btns">
          <AppButton className="btn-ghost" autoFocus onClick={cancelHostKey}>Cancel</AppButton>
          {changed ? (
            <AppButton className="btn-primary danger" onClick={() => confirmHostKey(true)}>
              Replace saved key and connect
            </AppButton>
          ) : (
            <AppButton className="btn-primary" onClick={() => confirmHostKey(false)}>Trust and connect</AppButton>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
