import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import * as api from "../api";
import { errorMessage } from "../errors";
import Appearance from "./Appearance";
import { RecoverySetting } from "./Recovery";
import { SavedDrafts } from "./DraftMenu";
import Shortcuts from "./Shortcuts";
import { cmpVer, isWindows } from "../util";
import type { Host, UpdateInfo } from "../types";

const pages = ["Appearance", "Shortcuts", "Connections", "Updates"] as const;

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
    getVersion().then(setVer).catch(() => setVer(""));
  }, []);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (page === "Connections" && editId) setEditId(null);
      else if (page === "Connections" && delId) setDelId(null);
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
        <div className="modal-title op-line">
          <span>Settings</span>
          <button className="btn-ghost" onClick={() => {
            onClose();
            useStore.getState().openTool({kind:"sync"});
          }}>Folder Sync…</button>
        </div>

        <nav className="settings-tabs" aria-label="Settings sections">
          {pages.map(name => <button key={name} autoFocus={name === "Appearance"}
            aria-pressed={name === page} onClick={() => setPage(name)}>{name}</button>)}
        </nav>
        <div className="settings-page" key={page}>
        {page === "Appearance" && <Appearance />}
        {page === "Shortcuts" && <Shortcuts />}
        {page === "Connections" && <>
        <RecoverySetting />
        {hostsError && <div className="set-upd-msg err">{hostsError}</div>}
        <div className="set-hosts">
          {hosts.length === 0 && <div className="set-empty">No connections yet. Add one with “New connection” on the home screen</div>}
          {hosts.map((h) => (
            <div className="set-host-row" key={h.id}>
              {delId === h.id ? (
                <>
                  <span className="set-del-tip">Delete “{h.name}”? Its saved credentials are removed too</span>
                  <button className="btn-mini danger" onClick={() => commitDelete(h)}>Delete</button>
                  <button className="btn-mini" onClick={() => setDelId(null)}>Cancel</button>
                </>
              ) : editId === h.id ? (
                <>
                  <input
                    className="set-rename-input"
                    autoFocus
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename(h);
                    }}
                  />
                  <button className="btn-mini primary" onClick={() => commitRename(h)}>Save</button>
                  <button className="btn-mini" onClick={() => setEditId(null)}>Cancel</button>
                </>
              ) : (
                <>
                  <div className="set-host-info">
                    <span className="set-host-name">{h.name}</span>
                    <span className="set-host-addr">{h.username}@{h.host}:{h.port}</span>
                  </div>
                  <button
                    className="icon-btn"
                    title="Rename"
                    onClick={() => {
                      setEditId(h.id);
                      setEditName(h.name);
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                      <path d="M11.3 2.3l2.4 2.4L5.4 13H3v-2.4z" />
                      <path d="M9.8 3.8l2.4 2.4" />
                    </svg>
                  </button>
                  <button className="icon-btn danger" title="Delete connection" onClick={() => setDelId(h.id)}>
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                      <path d="M2.8 4.2h10.4" />
                      <path d="M6.2 4.2V2.6h3.6v1.6" />
                      <path d="M4.4 4.2l.5 9.2h6.2l.5-9.2" />
                      <path d="M6.6 6.6v4.4M9.4 6.6v4.4" />
                    </svg>
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
        <div className="set-hint">Renaming only changes the display name and tab title. Deleting removes the connection and its saved credentials and closes its open sessions.</div>
        <SavedDrafts />
        </>}
        {page === "Updates" && <>
        <div className="set-upd">
          <span className="set-ver">Current version v{ver || "…"}</span>
          <button className="btn-mini" disabled={upd.kind === "checking"} onClick={check}>
            {upd.kind === "checking" ? "Checking…" : "Check for updates"}
          </button>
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
                <button className="btn-mini primary" onClick={startDownload}>Download update</button>
              )}
              <button className="btn-mini" onClick={() => api.openReleasePage().catch((e) => showToast(errorMessage(e)))}>
                Open release page
              </button>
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
              <button className="btn-mini primary" disabled={installing} onClick={install}>
                {installing ? "Starting…" : installLabel}
              </button>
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
            <button className="btn-mini" onClick={() => pickDir("linuxssh.updDir", setUpdDir)}>Choose folder</button>
            {updDir && <button className="btn-mini" onClick={() => resetDir("linuxssh.updDir", setUpdDir)}>Reset</button>}
          </div>
          {isWindows() && (
            <div className="set-path-row">
              <span className="set-path-label">Install folder</span>
              <span className="set-path-val" title={instDir || "Current install location"}>{instDir || "Default: current install location"}</span>
              <button className="btn-mini" onClick={() => pickDir("linuxssh.instDir", setInstDir)}>Choose folder</button>
              {instDir && <button className="btn-mini" onClick={() => resetDir("linuxssh.instDir", setInstDir)}>Reset</button>}
            </div>
          )}
        </div>
        <div className="set-hint">Updates come from GitHub Releases. In-app updates require a trusted maintainer signature and a matching SHA-256 checksum. Downloaded installers stay in the chosen folder.</div>

        </>}
        </div>
        <div className="modal-btns">
          <button className="btn-primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
