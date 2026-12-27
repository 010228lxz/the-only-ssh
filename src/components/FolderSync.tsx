import { AppButton } from "./AppButton";
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { X } from "lucide-react";
import { useStore } from "../store";
import { useFileLibrary } from "../fileTools";
import { getThemePref, setThemePref, type ThemePref } from "../theme";
import type { Host } from "../types";
import { errorMessage } from "../errors";

type Profile = Pick<Host, "name" | "group" | "username" | "host" | "port">;
type Snapshot = { version: 1; theme: ThemePref; sidebar_width: number; edit_default: boolean; hosts: Profile[] };
const key = "linuxssh.syncFolder";
const identity = (h: Profile) => JSON.stringify([h.username.trim(), h.host.trim().toLowerCase(), h.port]);
function unique(items: Profile[], existing: Profile[]) {
  const seen = new Set(existing.map(identity));
  return items.filter((h) => {
    const value = identity(h);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}
export default function FolderSync() {
  const { hosts, hostsError, openTool, sidebarWidth, saveHost, setSidebarWidth } = useStore();
  const { editDefault, setEditDefault } = useFileLibrary();
  const [folder, setFolder] = useState(() => localStorage.getItem(key) ?? "");
  const [snapshot, setSnapshot] = useState<Snapshot | null>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const profiles = unique(
    hosts
      .filter((h) => !h.jump_ids?.length)
      .map(({ name, group, host, port, username }) => ({ name, group, host, port, username })),
    [],
  );
  const fresh = unique(snapshot?.hosts ?? [], hosts);
  const exchange = async (dir: string, publish = false) => {
    setMessage("");
    setBusy(true);
    setConfirm(false);
    const save: Snapshot | null = publish
      ? {
          version: 1,
          theme: getThemePref(),
          sidebar_width: Math.round(sidebarWidth),
          edit_default: editDefault,
          hosts: profiles,
        }
      : null;
    try {
      const next = await invoke<Snapshot | null>("sync_file", { folder: dir, save, expected: snapshot ?? null });
      setSnapshot(next);
      setFolder(dir);
      localStorage.setItem(key, dir);
      if (publish) setMessage("Published to the-only-ssh.sync.json");
    } catch (e) {
      setSnapshot(undefined);
      setMessage(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (folder) void exchange(folder);
  }, []);
  async function choose() {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Choose an iCloud Drive or shared folder",
      });
      if (typeof selected === "string") await exchange(selected);
    } catch (e) {
      setMessage(errorMessage(e));
    }
  }
  async function apply() {
    if (!snapshot) return;
    setBusy(true);
    try {
      for (const h of fresh) await saveHost({ ...h, id: "", auth: "password", save_password: false });
      setThemePref(snapshot.theme);
      setSidebarWidth(snapshot.sidebar_width);
      setEditDefault(snapshot.edit_default);
      setMessage(`Preferences applied · ${fresh.length} host${fresh.length === 1 ? "" : "s"} added`);
    } catch (e) {
      setMessage(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="modal ops" role="dialog" aria-label="Folder Sync">
      <header className="op-line">
        <h2>Folder Sync</h2>
        <AppButton className="icon-btn" disabled={busy} title="Close folder sync" onClick={() => openTool(null)}>
          <X size={18} />
        </AppButton>
      </header>
      <small>
        Choose iCloud Drive or another shared folder. Publish and apply changes manually on each computer. Anyone
        with access to the folder can read hostnames, addresses and usernames.
      </small>
      <div className="op-card">
        <div className="op-line">
          <b>{folder || "Sync is off"}</b>
          {folder && (
            <AppButton
              className="btn-ghost"
              disabled={busy}
              onClick={() => {
                setFolder("");
                localStorage.removeItem(key);
                setSnapshot(undefined);
                setMessage("Sync is off. The shared file remains in the folder.");
                setConfirm(false);
              }}
            >
              Disconnect
            </AppButton>
          )}
          <AppButton className="btn-ghost" disabled={busy} onClick={choose}>
            Choose Folder
          </AppButton>
        </div>
        <small>
          Includes theme, sidebar width, editor preference and {profiles.length} direct host profiles. Excludes
          credentials, keys, jump routes, commands and trusted fingerprints.
        </small>
      </div>
      {folder && (
        <>
          <div className="op-line">
            <b>
              {snapshot
                ? `Shared file · ${fresh.length} new profiles`
                : snapshot === null
                  ? "No shared file yet"
                  : "Shared file"}
            </b>
            <AppButton className="btn-ghost" disabled={busy} onClick={() => exchange(folder)}>
              Refresh
            </AppButton>
          </div>
          {snapshot && (
            <>
              <small>
                Theme · {snapshot.theme}　 Sidebar · {snapshot.sidebar_width}px　 Open files ·{" "}
                {snapshot.edit_default ? "edit" : "preview"}
              </small>
              {fresh.length > 0 && (
                <div className="op-list">
                  {fresh.map((h) => (
                    <div key={identity(h)} className="op-line">
                      <b>{h.name}</b>
                      <span>
                        {h.username}@{h.host}:{h.port}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <small>
                Applying adds new hosts with password prompts and keeps existing hosts. Check each address before
                connecting.
              </small>
            </>
          )}
          {confirm && <b>Replace the shared file with this computer’s profiles and preferences?</b>}
          <div className="op-line">
            {confirm ? (
              <AppButton className="btn-ghost" onClick={() => setConfirm(false)}>
                Cancel
              </AppButton>
            ) : (
              <AppButton disabled={!snapshot || busy || !!hostsError} className="btn-ghost" onClick={apply}>
                Apply to This Computer
              </AppButton>
            )}
            <AppButton
              disabled={busy || snapshot === undefined || !!hostsError}
              className="btn-primary"
              onClick={() => (snapshot && !confirm ? setConfirm(true) : exchange(folder, true))}
            >
              {confirm ? "Replace File" : "Publish to Folder"}
            </AppButton>
          </div>
        </>
      )}
      {message && <div role="status">{message}</div>}
    </section>
  );
}
