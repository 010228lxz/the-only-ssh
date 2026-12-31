import { AppButton } from "./AppButton";
import { useEffect } from "react";
import { TriangleAlert } from "lucide-react";
import { isMac } from "../util";
import { useStore } from "../store";
import type { AppError } from "../errors";

function diagnosis({ kind, details }: AppError) {
  if (kind === "key_file") return ["Private key unavailable", "Check the key path and file permissions."];
  switch (details?.stage) {
    case "resolve": return ["Host lookup failed", "Check the spelling, DNS settings and VPN connection."];
    case "tcp":
      if (isMac() && details.os_code === 65) {
        return ["Host unreachable", "Check the route or VPN. For a local server, allow The Only SSH in System Settings → Privacy & Security → Local Network, then reopen the app."];
      }
      if (details.refused) return ["Connection refused", "Check that SSH is listening on this port."];
      return ["Network connection failed", "Check the address, port, network and firewall."];
    case "handshake": return ["SSH handshake failed", "Check that the port serves SSH and the server supports compatible algorithms."];
    case "host_key": return ["Host verification failed", "Check the fingerprint with the server administrator."];
    case "auth": return ["Authentication failed", "Check your username and credentials."];
    case "shell": return ["Couldn’t open a shell", "Check that the account allows interactive SSH sessions."];
    default: return [kind === "auth_failed" ? "Authentication failed" : "Connection failed", ""];
  }
}

export function ConnectionError() {
  const failure = useStore(s => s.connectionError);
  if (!failure) return null;
  const [title, hint] = diagnosis(failure.error);
  return <div className="connection-error" role="alert">
    <TriangleAlert size={19} />
    <div><strong>{title}</strong><div>{failure.error.message}</div>{hint && <div>{hint}</div>}</div>
  </div>;
}

export function RetryConnection() {
  const { connectionError, closeDialog, connect, hosts, openDialog } = useStore();
  useEffect(() => {
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") closeDialog(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [closeDialog]);
  if (!connectionError) return null;
  const { hostId, options } = connectionError;
  const host = options.temporary ?? hosts.find(h => h.id === hostId);
  return <div className="modal-mask">
    <div className="modal" role="dialog" aria-label="Connection failed">
      <div className="modal-title">{host?.name ?? "SSH connection"}</div>
      <ConnectionError />
      <div className="modal-btns">
        {host && <AppButton className="btn-ghost" onClick={() => openDialog(options.temporary ? { mode:"new", quick:true, host } : { mode: "edit", host, options })}>Edit Connection</AppButton>}
        <AppButton className="btn-ghost" onClick={closeDialog}>Cancel</AppButton>
        {host && <AppButton autoFocus className="btn-primary" onClick={() => connect(hostId, undefined, options)}>Retry</AppButton>}
      </div>
    </div>
  </div>;
}
