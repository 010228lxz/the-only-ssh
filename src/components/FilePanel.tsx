import { useEffect, useRef, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useStore } from "../store";
import * as api from "../api";
import { errorMessage } from "../errors";
import { baseName, fmtPerm, fmtSize, fmtTime, joinRemote, parentDir } from "../util";
import FileTree from "./FileTree";
import type { Ask } from "./ConflictDialog";
import type { ConflictPolicy, FileEntry } from "../types";

const FolderIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.3 1.5h5.9c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z" fill="#64a8ff" opacity="0.85" />
  </svg>
);

const EXT_COLORS: Record<string, string> = {
  py: "#bf5af2",
  md: "#64d2ff",
  sh: "#30d158",
  bash: "#30d158",
  json: "#ff9f0a",
  yml: "#ff9f0a",
  yaml: "#ff9f0a",
  js: "#ffd60a",
  ts: "#0a84ff",
  log: "#8e8e93",
  txt: "#8e8e93",
};

const FileIcon = ({ name }: { name: string }) => {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const color = EXT_COLORS[ext] ?? "#8e8e93";
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth="1.2">
      <path d="M4 1.5h5.5L12.5 4.5v10h-8.5z" />
      <path d="M9.5 1.5v3h3" />
    </svg>
  );
};

/**
 * Uploads local files/folders into `dir`. Destinations that already exist are looked up first
 * and the user decides whether to overwrite (or merge into) them.
 */
async function startUploads(sid: string, dir: string, paths: string[], ask: Ask) {
  const toast = useStore.getState().showToast;
  const targets = paths.map((p) => ({ local: p, remote: joinRemote(dir, baseName(p)) }));
  let policy: ConflictPolicy = "fail";
  const existing = new Set<string>();
  try {
    const stats = await api.sftpStat(
      sid,
      targets.map((t) => t.remote)
    );
    targets.forEach((t, i) => { if (stats[i]) existing.add(t.remote); });
    const clashes = targets
      .map((t, i) => ({ name: baseName(t.remote), stat: stats[i] }))
      .filter((c) => c.stat);
    if (clashes.length > 0) {
      const folders = clashes.some((c) => c.stat!.is_dir);
      const names = clashes.map((c) => c.name);
      const choice = await ask({
        title: clashes.length === 1 ? `"${names[0]}" already exists` : `${clashes.length} items already exist`,
        message: folders
          ? "These items already exist on the server. Folders are merged: files with the same name are overwritten or skipped."
          : "These files already exist on the server. Overwriting replaces them only after the new upload is complete.",
        names,
        overwriteLabel: folders ? "Merge and overwrite" : "Overwrite",
        skipLabel: folders ? "Merge, keep existing" : "Skip existing",
        allowSkip: clashes.length > 1 || folders,
      });
      if (choice === "cancel") return;
      policy = choice;
    }
  } catch (e) {
    toast(errorMessage(e));
    return;
  }
  for (const t of targets) {
    api.sftpUpload(sid, t.local, t.remote, existing.has(t.remote) ? policy : "fail").catch((err) => toast(errorMessage(err)));
  }
}

export default function FilePanel({ ask }: { ask: Ask }) {
  const { sessions, activeId, files, listFiles, showToast } = useStore();
  const active = sessions.find((s) => s.id === activeId) ?? null;
  const fs = activeId ? files[activeId] : undefined;

  const [selected, setSelected] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [treeOpen, setTreeOpen] = useState(() => localStorage.getItem("linuxssh.filetree") !== "0");
  const [treeW, setTreeW] = useState(() => {
    const w = Number(localStorage.getItem("linuxssh.filetreeW"));
    return w >= 150 && w <= 420 ? w : 216;
  });
  const mkdirRef = useRef<HTMLInputElement>(null);

  const startTreeDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = treeW;
    const move = (ev: MouseEvent) => {
      const w = Math.min(420, Math.max(150, startW + ev.clientX - startX));
      setTreeW(w);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing-h");
      localStorage.setItem("linuxssh.filetreeW", String(treeWRef.current));
    };
    document.body.classList.add("resizing-h");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const treeWRef = useRef(treeW);
  treeWRef.current = treeW;

  // Drag-and-drop upload: a webview-level event that carries the real local paths
  useEffect(() => {
    let un: (() => void) | undefined;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        const st = useStore.getState();
        const sid = st.activeId;
        const cur = sid ? st.files[sid] : undefined;
        const event = e.payload;
        if (disposed) return;
        if (!sid || !cur || cur.loading || cur.error || event.type === "leave" ||
            !st.sessions.some((s) => s.id === sid && s.connected) ||
            st.view !== "terminal" || document.querySelector(".modal-mask")) {
          setDragOver(false);
          return;
        }
        // Tauri reports physical pixels. Hit-test the topmost DOM element in
        // CSS pixels on every event, including a drop without a preceding over.
        const { x, y } = event.position.toLogical(window.devicePixelRatio);
        const hit = Number.isFinite(x) && Number.isFinite(y) &&
          panel.current?.contains(document.elementFromPoint(x, y));
        setDragOver(!!hit && event.type !== "drop");
        if (hit && event.type === "drop" && event.paths.length) {
          void startUploads(sid, cur.path, event.paths, ask);
        }
      })
      .then((f) => {
        if (disposed) f();
        else un = f;
      });
    return () => {
      disposed = true;
      un?.();
    };
  }, [ask]);

  useEffect(() => {
    if (mkdirOpen) mkdirRef.current?.focus();
  }, [mkdirOpen]);

  if (!active || !fs) {
    return (
      <div className="files-card files-empty">
        <span>Connect to a host to browse and manage remote files here</span>
      </div>
    );
  }

  const sid = active.id;
  const crumbs = fs.path.split("/").filter(Boolean);

  const goto = (p: string) => {
    setSelected(null);
    setConfirmDel(null);
    listFiles(sid, p);
  };

  const onUpload = async () => {
    const picked = await openDialog({ multiple: true, title: "Choose files to upload" });
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    await startUploads(sid, fs.path, paths, ask);
  };

  const onUploadDir = async () => {
    const picked = await openDialog({ directory: true, title: "Choose a folder to upload" });
    if (typeof picked !== "string" || !picked) return;
    await startUploads(sid, fs.path, [picked], ask);
  };

  /** Symbolic links whose target type has not been looked up yet are resolved on demand. */
  const resolveLink = async (f: FileEntry): Promise<FileEntry> => {
    if (!f.is_symlink || !f.link_unresolved) return f;
    try {
      const [st] = await api.sftpStat(sid, [f.path]);
      return { ...f, is_dir: !!st?.is_dir, link_unresolved: false };
    } catch {
      return f;
    }
  };

  const onDownload = async (entry: FileEntry) => {
    const f = await resolveLink(entry);
    if (f.is_dir) {
      const dir = await openDialog({ directory: true, title: `Choose where to save the "${f.name}" folder` });
      if (!dir) return;
      try {
        const info = await api.localPathInfo(String(dir), f.name);
        let policy: ConflictPolicy = "fail";
        if (info.exists) {
          const choice = await ask({
            title: `"${f.name}" already exists`,
            message: info.is_dir
              ? "A folder with this name already exists there. The download is merged into it: files with the same name are overwritten or skipped."
              : "A file with this name already exists there.",
            names: [f.name],
            overwriteLabel: info.is_dir ? "Merge and overwrite" : "Overwrite",
            skipLabel: "Merge, keep existing",
            allowSkip: info.is_dir,
          });
          if (choice === "cancel") return;
          policy = choice;
        }
        await api.sftpDownload(sid, f.path, info.path, policy);
      } catch (e) {
        showToast(errorMessage(e));
      }
      return;
    }
    // A save dialog cannot grant permission to overwrite a file that appears later.
    const dest = await saveDialog({ defaultPath: f.name, title: "Save as" });
    if (!dest) return;
    try {
      await api.sftpDownload(sid, f.path, dest, "fail");
    } catch (e) {
      showToast(errorMessage(e));
    }
  };

  const openEntry = async (entry: FileEntry) => {
    const f = await resolveLink(entry);
    if (f.is_dir) goto(f.path);
    else onDownload(f);
  };

  const onDelete = async (f: FileEntry) => {
    if (confirmDel !== f.path) {
      setConfirmDel(f.path);
      return;
    }
    setConfirmDel(null);
    try {
      // A link to a folder is removed as a link, never as a folder
      await api.sftpRemove(sid, f.path, f.is_dir && !f.is_symlink);
      showToast(`Deleted ${f.name}`);
      goto(fs.path);
    } catch (e) {
      showToast(errorMessage(e));
    }
  };

  const submitMkdir = async () => {
    const name = mkdirName.trim();
    setMkdirOpen(false);
    setMkdirName("");
    if (!name) return;
    try {
      await api.sftpMkdir(sid, joinRemote(fs.path, name));
      goto(fs.path);
    } catch (e) {
      showToast(errorMessage(e));
    }
  };

  const typeLabel = (f: FileEntry) => (f.is_symlink ? "Link" : f.is_dir ? "Folder" : "File");

  return (
    <div ref={panel} className={`files-card ${dragOver ? "drag-over" : ""}`}>
      <div className="files-toolbar">
        <button
          className={`icon-btn ${treeOpen ? "on" : ""}`}
          title={treeOpen ? "Hide folder tree" : "Show folder tree"}
          onClick={() =>
            setTreeOpen((v) => {
              localStorage.setItem("linuxssh.filetree", v ? "0" : "1");
              return !v;
            })
          }
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M6 2.5v11" /></svg>
        </button>
        <div className="path-wrap">
        <div className="crumbs">
          <span className="crumb" onClick={() => goto("/")}>/</span>
          {crumbs.map((c, i) => (
            <span key={i} className="crumb-wrap">
              <span
                className={`crumb ${i === crumbs.length - 1 ? "current" : ""}`}
                onClick={() => goto("/" + crumbs.slice(0, i + 1).join("/"))}
              >
                {c}
              </span>
              {i < crumbs.length - 1 && <span className="crumb-sep">›</span>}
            </span>
          ))}
        </div>
        <button className="icon-btn" title="Parent folder" onClick={() => goto(parentDir(fs.path))}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M13 8H3M7.5 3.5L3 8l4.5 4.5" /></svg>
        </button>
        </div>
        <div className="files-actions">
          <button className="icon-btn" title="Refresh" onClick={() => goto(fs.path)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 1.5v3h-3" /></svg>
          </button>
          <button className="icon-btn" title="New folder" onClick={() => setMkdirOpen(true)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"><path d="M1.5 4.5c0-.6.4-1 1-1h3.2l1.3 1.5h6c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1h-10.5c-.6 0-1-.4-1-1zM8 7v4M6 9h4" /></svg>
          </button>
          <button className="btn-mini primary" title="Upload files" onClick={onUpload}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M8 12V3M4 6.5L8 2.5l4 4M2.5 13.5h11" /></svg>
            Upload
          </button>
          <button className="btn-mini" title="Upload a whole folder (recursively)" onClick={onUploadDir}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M1.5 4.5c0-.6.4-1 1-1h3.2l1.3 1.5h6c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1h-10.5c-.6 0-1-.4-1-1zM8 10V6M6 7.5L8 5.5l2 2" /></svg>
            Upload folder
          </button>
        </div>
      </div>

      {mkdirOpen && (
        <div className="mkdir-row">
          <FolderIcon />
          <input
            ref={mkdirRef}
            value={mkdirName}
            placeholder="New folder name, press Enter to create"
            onChange={(e) => setMkdirName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitMkdir();
              if (e.key === "Escape") { setMkdirOpen(false); setMkdirName(""); }
            }}
            onBlur={submitMkdir}
          />
        </div>
      )}

      <div className="files-body">
        {treeOpen && (
          <>
            <FileTree key={sid} sid={sid} currentPath={fs.path} onNavigate={goto} width={treeW} />
            <div className="ft-grip" title="Drag to resize the folder tree" onMouseDown={startTreeDrag}>
              <div className="ft-grip-line" />
            </div>
          </>
        )}
        <div className="files-scroll">
        {fs.loading && <div className="files-hint">Loading…</div>}
        {fs.error && (
          <div className="files-hint error">
            {fs.error}
            <button className="btn-mini" onClick={() => goto(fs.path)}>Retry</button>
          </div>
        )}
        {!fs.loading && !fs.error && (
          <table className="files-table">
            <thead>
              <tr>
                <th className="col-name">Name</th>
                <th className="col-size">Size</th>
                <th className="col-type">Type</th>
                <th className="col-time">Modified</th>
                <th className="col-perm">Permissions</th>
                <th className="col-owner" title="User ID (group ID)">Owner</th>
                <th className="col-act" />
              </tr>
            </thead>
            <tbody>
              {fs.entries.length === 0 && (
                <tr><td colSpan={7} className="files-hint">Empty folder</td></tr>
              )}
              {fs.entries.map((f) => (
                <tr
                  key={f.path}
                  className={selected === f.path ? "selected" : ""}
                  onClick={() => { setSelected(f.path); setConfirmDel(null); }}
                  onDoubleClick={() => openEntry(f)}
                >
                  <td className="col-name">
                    <span className="file-icon">{f.is_dir ? <FolderIcon /> : <FileIcon name={f.name} />}</span>
                    <span className={`file-name ${f.is_symlink ? "is-link" : ""}`} title={f.is_symlink ? "Symbolic link" : undefined}>{f.name}</span>
                  </td>
                  <td className="col-size">{f.is_dir ? "—" : fmtSize(f.size)}</td>
                  <td className="col-type">{typeLabel(f)}</td>
                  <td className="col-time">{fmtTime(f.mtime)}</td>
                  <td className="col-perm mono">{fmtPerm(f.perm, f.is_dir, f.is_symlink)}</td>
                  <td className="col-owner">{f.uid}({f.gid})</td>
                  <td className="col-act" onClick={(e) => e.stopPropagation()}>
                    {confirmDel !== f.path && (
                      <button className="icon-btn" title={f.is_dir ? "Download folder" : "Download"} onClick={() => onDownload(f)}>
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M8 2.5v9M4 8l4 4 4-4M2.5 13.5h11" /></svg>
                      </button>
                    )}
                    <button
                      className={`icon-btn ${confirmDel === f.path ? "danger" : ""}`}
                      title={confirmDel === f.path ? "Click again to confirm deletion" : "Delete"}
                      onClick={() => onDelete(f)}
                    >
                      {confirmDel === f.path ? (
                        <span className="confirm-text">Delete?</span>
                      ) : (
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"><path d="M2.5 4h11M6.5 4V2.5h3V4M4 4l.7 9.5h6.6L12 4" /></svg>
                      )}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        </div>
      </div>

      {dragOver && <div className="drop-mask">Drop to upload to {fs.path}</div>}
    </div>
  );
}
