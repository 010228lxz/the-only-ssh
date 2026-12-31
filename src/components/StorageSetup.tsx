import { GlassCard } from "./liquid-glass/glass-card";
import { GlassButton } from "./liquid-glass/glass-button";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type ReactNode } from "react";
import { errorMessage } from "../errors";

type Preview = { hosts: number; fingerprints: number; keys: number };

// Keep the app unmounted until the storage decision is committed. In particular,
// recovery and host loading must never see an empty list during an upgrade.
export default function StorageSetup({ children }: { children: ReactNode }) {
  const [preview, setPreview] = useState<Preview>();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [fresh, setFresh] = useState(false);

  async function prepare(copy?: boolean) {
    setBusy(true);
    setError("");
    try {
      const result = await invoke<Preview | null>("prepare_storage", { copy: copy ?? null });
      if (result) setPreview(result);
      else setReady(true);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void prepare(); }, []);
  if (ready) return children;
  if (busy && !preview && !fresh) return <div className="modal-mask" role="status">Checking local storage…</div>;
  return <div className="modal-mask">
    <div className="glass-ui"><GlassCard className="storage-card" role="dialog" aria-labelledby="setup-title" aria-modal="true" aria-busy={busy}>
      <h1 className="modal-title" id="setup-title">{fresh ? "Start without importing?" : "Set up separate storage"}</h1>
      <p>The Only SSH now keeps its own data. Earlier versions shared a folder with LinuxSSH.</p>
      {fresh ? <p>This skips the one-time import. Your original files will stay in the LinuxSSH folder.</p> : <>
        {preview && <p><b>Profiles ({preview.hosts}) · Trusted fingerprints ({preview.fingerprints}) · Managed keys ({preview.keys})</b></p>}
        <p>Import copies these items and leaves the originals untouched. Import only if you trust the saved fingerprints. Close older versions first.</p>
        <p>Passwords and passphrases stay in the old credential store. Enter them again when connecting.</p>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="modal-btns">
        <GlassButton disabled={busy} onClick={() => { setError(""); setFresh(!fresh); }}>
          {fresh ? "Back" : "Start fresh…"}
        </GlassButton>
        <GlassButton material="tinted" disabled={busy} onClick={() => prepare(fresh ? false : error || !preview ? undefined : true)}>
          {busy ? "Working…" : fresh ? "Start fresh" : error || !preview ? "Retry" : "Import a copy"}
        </GlassButton>
      </div>
    </GlassCard></div>
  </div>;
}
