import Highlights from "./Highlights";
import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FolderSync, Trash2 } from "lucide-react";
import { AppButton } from "./AppButton";
import { GlassTabs } from "./liquid-glass/glass-tabs";
import { GlassButton } from "./liquid-glass/glass-button";
import { useStore } from "../store";
import * as api from "../api";
import { errorMessage } from "../errors";
import Appearance from "./Appearance";
import PanelScroll from "./PanelScroll";
import { EditConnectionButton } from "./Library";
import { RecoverySetting } from "./Recovery";
import { SavedDrafts } from "./DraftMenu";
import Shortcuts from "./Shortcuts";
import { cmpVer, isWindows } from "../util";
import type { Host, UpdateInfo } from "../types";

const pages = ["Appearance", "Shortcuts", "Highlights", "Data", "Updates"] as const;
const sections = pages.map(value => ({ value, label: value }));

interface UpdState {
  kind: "idle" | "checking" | "latest" | "newer" | "found" | "downloading" | "ready" | "error";
  tag?: string;
  info?: UpdateInfo;
  msg?: string;
  got?: number;
  total?: number;
}

export default function Settings({ onClose }: { onClose: () => void }) {
  const { hosts, hostsError, saveHost, deleteHost, showToast } = useStore();
  const [page, setPage] = useState<typeof pages[number]>("Appearance");
  const [ver, setVer] = useState("");
  const [upd, setUpd] = useState<UpdState>({ kind: "idle" });
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [delId, setDelId] = useState<string | null>(null);
  const [updDir, setUpdDir] = useState(() => localStorage.getItem("linuxssh.updDir") || "");
  const [instDir, setInstDir] = useState(() => localStorage.getItem("linuxssh.instDir") || "");
  const [installing, setInstalling] = useState(false);
  const installingRef = useRef(false);
  const navigation = useRef<HTMLDivElement>(null);

  const pickDir = async (key: "linuxssh.updDir" | "linuxssh.instDir", set: (v: string) => void) => {
    const p = await openDialog({ directory: true, multiple: false, title: "Choose a folder" });
    if (typeof p === "string" && p) {
      localStorage.setItem(key, p);
      set(p);
    }
  };
  const resetDir = (key: "linuxssh.updDir" | "linuxssh.instDir", set: (v: string) => void) => {
    localStorage.removeItem(key);
    set("");
  };

  useEffect(() => {
    navigation.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus({ preventScroll: true });
    getVersion().then(setVer).catch(() => setVer(""));
  }, []);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (page === "Data" && editId) setEditId(null);
      else if (page === "Data" && delId) setDelId(null);
      else onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [page, editId, delId, onClose]);

  const check = async () => {
    setUpd({ kind: "checking" });
    try {
      const j = await api.checkUpdate();
      const tag = String(j.tag_name || "").replace(/^v/, "");
      if (!ver) setUpd({ kind: "latest", tag });
      else if (cmpVer(tag, ver) > 0) setUpd({ kind: "found", tag, info: j });
      else if (cmpVer(tag, ver) < 0) setUpd({ kind: "newer", tag });
      else setUpd({ kind: "latest", tag });
    } catch (e) {
      setUpd({ kind: "error", msg: errorMessage(e) });
    }
  };

  const startDownload = async () => {
    const { tag, info } = upd;
    setUpd({ kind: "downloading", tag, info, got: 0, total: 0 });
    const un = await listen<{ transferred: number; total: number }>("update:progress", (e) => {
      setUpd((s) => ({ ...s, got: e.payload.transferred, total: e.payload.total }));
    });
    try {
      await api.downloadUpdate(updDir || undefined);
      un();
      setUpd({ kind: "ready", tag, info });
    } catch (e) {
      un();
      setUpd({ kind: "error", msg: errorMessage(e) });
    }
  };

  const commitRename = async (h: Host) => {
    const name = editName.trim();
    setEditId(null);
    if (!name || name === h.name) return;
    try {
      await saveHost({ ...h, name });
      showToast(`Renamed to "${name}"`);
    } catch (e) {
      showToast(errorMessage(e));
    }
  };

  const commitDelete = async (h: Host) => {
    setDelId(null);
    try {
      await deleteHost(h.id);
      showToast(`Deleted "${h.name}"`);
    } catch (e) {
      showToast(errorMessage(e));
    }
  };

  const install = async () => {
    // A ref, because a second click can arrive before the disabled button has re-rendered
    if (installingRef.current) return;
    installingRef.current = true;
    setInstalling(true);
    try {
      await api.installUpdate(instDir || undefined);
      // Where the installer replaces the app, the app exits now and the button stays disabled;
      // opening a disk image can safely be repeated.
      if (info?.install_mode === "open_package") {
        installingRef.current = false;
        setInstalling(false);
      }
    } catch (e) {
      installingRef.current = false;
      setInstalling(false);
      showToast(errorMessage(e));
    }
  };

  const info = upd.info;
  const asset = info?.asset ?? null;
  const canDownload = !!asset && asset.sha256_available && asset.signature_verified && info?.install_mode !== "release_page";
  const installLabel = info?.install_mode === "open_package" ? "Open installer" : "Install update and restart";

  return (
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal settings-modal" role="dialog" aria-label="Settings" aria-modal="true">
        <div className="modal-title op-line glass-ui">
          <span>Settings</span>
        </div>

        <div className="glass-ui" ref={navigation}>
          <GlassTabs aria-label="Settings sections" className="settings-tabs" size="lg"
            surface="hybrid"
            options={sections} value={page} onValueChange={setPage} />
        </div>
        <PanelScroll className="settings-page" key={page}>
          {page === "Appearance" && <Appearance />}
          {page === "Highlights" && <Highlights />}
          {page === "Shortcuts" && <Shortcuts />}
          {page === "Data" && <>
            <RecoverySetting />
            <div className="settings-sync glass-ui">
              <GlassButton icon={<FolderSync />} iconPosition="start" onClick={() => {
                onClose();
                useStore.getState().openTool({kind:"sync"});
              }}>Folder Sync…</GlassButton>
            </div>
            <SavedDrafts />
            <details className="profile-maintenance">
              <summary>Manage saved connections ({hosts.length})</summary>
              {hostsError && <div className="set-upd-msg err">{hostsError}</div>}
              <div className="set-hosts glass-ui">
                {hosts.length === 0 && <div className="set-empty">No connections yet. Add one with “New connection” on the home screen</div>}
                {hosts.map((h) => (
                  <div className="set-host-row" key={h.id}>
                    {delId === h.id ? (
                      <>
                        <span className="set-del-tip">Delete “{h.name}”? Its saved credentials are removed too</span>
                        <GlassButton size="sm" material="tinted" className="danger" onClick={() => commitDelete(h)}>Delete</GlassButton>
                        <GlassButton size="sm" onClick={() => setDelId(null)}>Cancel</GlassButton>
                      </>
                    ) : editId === h.id ? (
                      <>
                        <input
                          className="set-rename-input"
                          aria-label="Connection name"
                          autoFocus
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename(h);
                          }}
                        />
                        <GlassButton size="sm" material="tinted" className="glass-primary" onClick={() => commitRename(h)}>Save</GlassButton>
                        <GlassButton size="sm" onClick={() => setEditId(null)}>Cancel</GlassButton>
                      </>
                    ) : (
                      <>
                        <div className="set-host-info">
                          <AppButton quiet className="set-host-name" title="Rename" aria-label={`Rename ${h.name}`}
                            onClick={() => {
                              setEditId(h.id);
                              setEditName(h.name);
                            }}>{h.name}</AppButton>
                          <span className="set-host-addr">{h.username}@{h.host}:{h.port}</span>
                        </div>
                        <EditConnectionButton name={h.name} onClick={() => {
                          onClose();
                          useStore.getState().openDialog({ mode: "edit", host: h });
                        }} />
                        <AppButton quiet className="delete-connection" title="Delete connection" onClick={() => setDelId(h.id)}>
                          <Trash2 size={16} />
                        </AppButton>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {hosts.length > 0 && <div className="set-hint">Click a name to rename it or the pencil to edit connection details. Deleting a connection removes its saved credentials and closes its open sessions.</div>}
            </details>
          </>}
          {page === "Updates" && <section className="settings-updates glass-ui">
            <div className="set-upd">
              <span className="set-ver">Current version v{ver || "…"}</span>
              <GlassButton disabled={upd.kind === "checking"} onClick={check}>
                {upd.kind === "checking" ? "Checking…" : "Check for updates"}
              </GlassButton>
            </div>
            {upd.kind === "latest" && <div className="set-upd-msg ok">You’re up to date (v{upd.tag})</div>}
            {upd.kind === "newer" && (
              <div className="set-upd-msg newer">This build (v{ver}) is newer than the latest public release (v{upd.tag}); it is an unreleased test build and needs no update</div>
            )}
            {upd.kind === "found" && (
              <div className="set-upd-msg found">
                <span>Update available: v{upd.tag}</span>
                {!canDownload && (
                  <span className="set-upd-note">
                    {!asset
                      ? "This release has no installer for this platform."
                      : !asset.sha256_available
                        ? "This release publishes no checksum, so the app cannot verify a download. Open the release page to get it manually."
                        : "This build could not verify a maintainer signature. In-app installation is disabled."}
                  </span>
                )}
                <div className="set-upd-btns">
                  {canDownload && (
                    <GlassButton material="tinted" className="glass-primary" onClick={startDownload}>Download update</GlassButton>
                  )}
                  <GlassButton onClick={() => api.openReleasePage().catch((e) => showToast(errorMessage(e)))}>
                    Open release page
                  </GlassButton>
                </div>
              </div>
            )}
            {upd.kind === "downloading" && (
              <div className="set-upd-msg found">
                <span>
                  Downloading v{upd.tag} … {upd.total ? Math.min(99, Math.round(((upd.got ?? 0) / upd.total) * 100)) : 0}%
                </span>
                <div className="set-upd-bar">
                  <div style={{ width: `${upd.total ? Math.min(100, ((upd.got ?? 0) / upd.total) * 100) : 0}%` }} />
                </div>
              </div>
            )}
            {upd.kind === "ready" && (
              <div className="set-upd-msg found">
                <span>v{upd.tag} downloaded and verified</span>
                <div className="set-upd-btns">
                  <GlassButton material="tinted" className="glass-primary" disabled={installing} onClick={install}>
                    {installing ? "Starting…" : installLabel}
                  </GlassButton>
                </div>
                <span className="set-upd-note">
                  {info?.install_mode === "open_package"
                    ? "Opens the disk image; drag The Only SSH into Applications to finish. Your connections, credentials and preferences are kept."
                    : "Quietly removes the old version, installs to the chosen folder (by default the current install location) and starts the new one. Your connections, credentials and preferences are kept."}
                </span>
              </div>
            )}
            {upd.kind === "error" && <div className="set-upd-msg err">Update failed: {upd.msg}</div>}
            <div className="set-upd-paths">
              <div className="set-path-row">
                <span className="set-path-label">Update download folder</span>
                <span className="set-path-val" title={updDir || "Temporary folder (The Only SSH-update)"}>{updDir || "Default: temporary folder (The Only SSH-update)"}</span>
                <GlassButton onClick={() => pickDir("linuxssh.updDir", setUpdDir)}>Choose folder</GlassButton>
                {updDir && <GlassButton onClick={() => resetDir("linuxssh.updDir", setUpdDir)}>Reset</GlassButton>}
              </div>
              {isWindows() && (
                <div className="set-path-row">
                  <span className="set-path-label">Install folder</span>
                  <span className="set-path-val" title={instDir || "Current install location"}>{instDir || "Default: current install location"}</span>
                  <GlassButton onClick={() => pickDir("linuxssh.instDir", setInstDir)}>Choose folder</GlassButton>
                  {instDir && <GlassButton onClick={() => resetDir("linuxssh.instDir", setInstDir)}>Reset</GlassButton>}
                </div>
              )}
            </div>
            <div className="set-hint">Updates come from GitHub Releases. In-app updates require a trusted maintainer signature and a matching SHA-256 checksum. Downloaded installers stay in the chosen folder.</div>

          </section>}
        </PanelScroll>
        <div className="modal-btns glass-ui">
          <GlassButton material="tinted" className="glass-primary" onClick={onClose}>Done</GlassButton>
        </div>
      </div>
    </div>
  );
}
