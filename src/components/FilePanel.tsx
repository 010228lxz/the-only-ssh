import {ArchiveBrowser,archiveFile,type Archive} from "./ArchiveBrowser";
import FolderCompare from "./FolderCompare";
import type { Pair } from "../compare";
import {provider,type Location} from "../paneFiles";
import { startUploads } from "./fileUploads";
import { AppButton } from "./AppButton";
import { useDesktopMenu } from "./useDesktopMenu";
import { createMenuController, Menu, MenuContextTrigger } from "@ui-sdk/react/menu";
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from "./liquid-glass/glass-button-group";
import {
  GlassDropdownMenu, GlassDropdownMenuContent, GlassDropdownMenuItem, GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
} from "./liquid-glass/glass-dropdown-menu";
import {
  GlassMenu, GlassMenuCheckboxItem, GlassMenuContent, GlassMenuItem, GlassMenuSeparator, GlassMenuShortcut,
  GlassMenuSub, GlassMenuSubContent, GlassMenuSubTrigger, GlassMenuTrigger,
} from "./liquid-glass/glass-menu";
import "./fileMenus.css";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useStore } from "../store";
import { directTransfer } from "../transferRecovery";
import * as api from "../api";
import { errorMessage } from "../errors";
import { fmtPerm, fmtSize, fmtTime, joinRemote, parentDir } from "../util";
import { compareDirectory, fileAction, stageFiles, useFileLibrary, validName } from "../fileTools";
import { draftScope } from "../drafts";
import { insertInTerminal } from "../floating";
import DraftMenu from "./DraftMenu";
import Inspector, { type Inspect } from "./Inspector";
import { terminals } from "../util";
import { actionFor, useShortcutLabel } from "../shortcuts";
import {
  PanelLeft,
  Columns2,
  Search,
  ArchiveRestore,
  ArrowUp,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Download,
  Eye,
  EyeOff,
  FileArchive,
  FileDown,
  FilePenLine,
  FileText,
  Folder,
  FolderOpen,
  FolderSync,
  GitCompare,
  Info,
  Link2,
  MousePointerClick,
  Server,
  SquareTerminal,
  TextCursorInput,
  Trash2,
  Ellipsis,
  SquareArrowOutUpRight,
  PanelBottom,
  X,
  Star,
  File,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FolderPlus,
  RefreshCw,
  Upload,
} from "lucide-react";
import FileTree from "./FileTree";
import type { Ask } from "./ConflictDialog";
import type { ConflictPolicy, FileEntry, SessionInfo } from "../types";

const FolderIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path
      d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.3 1.5h5.9c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z"
      fill="#64a8ff"
      opacity="0.85"
    />
  </svg>
);

const FileIcon = () => <File size={16} />;

const DualPane = lazy(() => import("./DualPane"));

export default function FilePanel({ ask, session: active }: { ask: Ask; session: SessionInfo }) {
  const { sessions, activeId, files, listFiles, showToast, terminalFocus, view, setFilesMode, patchSession } = useStore();
  const sid = active.id;
  const previewLabel = useShortcutLabel("preview");
  const [scope] = useState(() => {
    const hosts = useStore.getState().hosts;
    const profile = hosts.find(host => host.id === active.hostId);
    return profile ? draftScope(profile, hosts) : "";
  });
  const full = view === "sftp";
  const [archive,browse]=useState<Archive>();
  const [folders,compareFolders]=useState<Pair<Location>>();
  const [dual, setDual] = useState(false);
  const shown = activeId === sid && (full || (!terminalFocus && view === "terminal" && (active.fileMode ?? "dock") === "dock"));
  const visible = shown && !dual;
  const fs = files[sid];
  const reveal = useStore((s) => (s.activeId === sid ? s.reveal : null));
  const { favorites, toggle, clipboard } = useFileLibrary();
  const bookmarks = favorites[active.hostId] ?? [];
  const { menu, setMenu, menuProps } = useDesktopMenu<"path" | "upload" | "actions" | "context" | null>(null);
  const [contextMenu] = useState(() => createMenuController());
  const [selected, setSelected] = useState<string[]>([]);
  const [inspector, setInspector] = useState<Inspect | null>(null);
  const [resumeTail] = useState(() => active.tailFiles);
  const [expanded, setExpanded] = useState(false);
  const crumbsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = crumbsRef.current;
    if (node && visible) node.scrollLeft = node.scrollWidth;
  }, [fs?.path, visible]);
  const [rename, setRename] = useState<FileEntry>();
  const { editDefault, setEditDefault } = useFileLibrary();
  const hidden = !!active.showHidden;
  const setHidden = (showHidden: boolean) => patchSession(sid, { showHidden });
  const [diff, setDiff] = useState<[string, string][] | null>(null);
  const [pathInput, setPathInput] = useState<string | null>(null);
  const anchor = useRef("");
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [treeOpen, setTreeOpen] = useState(() => localStorage.getItem("linuxssh.filetree") === "1");
  const [treeW, setTreeW] = useState(() => {
    const w = Number(localStorage.getItem("linuxssh.filetreeW"));
    return w >= 150 && w <= 420 ? w : 216;
  });
  const mkdirRef = useRef<HTMLInputElement>(null);

  const startTreeDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const handle = e.currentTarget;
    handle.classList.add("dragging");
    const startW = handle.previousElementSibling?.getBoundingClientRect().width ?? treeW;
    const move = (ev: MouseEvent) => {
      const w = Math.min(420, Math.max(150, startW + ev.clientX - startX));
      setTreeW(w);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing-h");
      handle.classList.remove("dragging");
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
    if (!visible) return;
    let un: (() => void) | undefined;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        const st = useStore.getState();
        const sid = st.activeId;
        const cur = sid ? st.files[sid] : undefined;
        const event = e.payload;
        if (disposed) return;
        if (
          sid !== active.id ||
          !cur ||
          cur.loading ||
          cur.error ||
          event.type === "leave" ||
          !st.sessions.some((s) => s.id === sid && s.connected) ||
          st.view === "monitor" || st.view === "library" ||
          !visible ||
          document.querySelector(".modal-mask")
        ) {
          setDragOver(false);
          return;
        }
        // Tauri reports physical pixels. Hit-test the topmost DOM element in
        // CSS pixels on every event, including a drop without a preceding over.
        const { x, y } = event.position.toLogical(window.devicePixelRatio);
        const hit =
          Number.isFinite(x) && Number.isFinite(y) && panel.current?.contains(document.elementFromPoint(x, y));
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
  }, [ask, visible, active.id]);

  useEffect(() => {
    if (mkdirOpen) mkdirRef.current?.focus();
  }, [mkdirOpen]);

  useEffect(() => {
    setConfirmDel(null);
    setMkdirOpen(false);
    setMenu(null);
    setRename(undefined);
    setDiff(null);
    setPathInput(null);
    setSelected([]);
    if (!useStore.getState().sessions.find((s) => s.id === sid)?.editing) setInspector(null);
  }, [fs?.path]);
  useEffect(() => {
    if (resumeTail?.length) {
      setInspector({file:resumeTail[0], files:resumeTail, mode:"tail"});
    }
  }, [resumeTail]);
  useEffect(() => {
    setMenu(null);
    setConfirmDel(null);
  }, [visible, full]);
  useEffect(() => {
    if (!inspector) setExpanded(false);
  }, [inspector]);
  useEffect(() => {
    if (!visible) return;
    const listen = (e: Event) => {
      if ((e as CustomEvent).detail === "hidden") setHidden(!hidden);
      else panel.current?.querySelector<HTMLButtonElement>("[title='File actions']")?.click();
    };
    window.addEventListener("file-command", listen);
    return () => window.removeEventListener("file-command", listen);
  }, [visible, hidden]);
  useEffect(() => {
    if (reveal) {
      setDual(false);
      setSelected([reveal]);
      if (reveal.split("/").pop()?.startsWith(".")) setHidden(true);
      setConfirmDel(null);
      useStore.setState({ reveal: null });
      requestAnimationFrame(() =>
        panel.current?.querySelector("tr.selected")?.scrollIntoView({ block: "center" }),
      );
    }
  }, [reveal]);

  if (!active || !fs) {
    return (
      <div className="files-card files-empty">
        <span>Connect to a host to browse and manage remote files here</span>
      </div>
    );
  }

  const crumbs = fs.path.split("/").filter(Boolean);

  const goto = (p: string, direction?: "back" | "forward") => {
    setSelected([]);
    setConfirmDel(null);
    listFiles(sid, p, direction);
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
            destructive: true,
            skipLabel: "Merge, keep existing",
            allowSkip: info.is_dir,
          });
          if (choice === "cancel") return;
          policy = choice;
        }
        await directTransfer("download", sid, info.path, f.path, policy);
      } catch (e) {
        showToast(errorMessage(e));
      }
      return;
    }
    // A save dialog cannot grant permission to overwrite a file that appears later.
    const dest = await saveDialog({ defaultPath: f.name, title: "Save as" });
    if (!dest) return;
    try {
      await directTransfer("download", sid, dest, f.path, "fail");
    } catch (e) {
      showToast(errorMessage(e));
    }
  };

  const openEntry = async (entry: FileEntry) => {
    const f = await resolveLink(entry);
    if (f.is_dir) goto(f.path);
    else if(archiveFile(f))browse({file:f,folder:{source:sid,path:fs.path}});
    else if (editDefault) inspect(f, "edit");
    else onDownload(f);
  };

  function closeRemovedPreview(path: string) {
    // A slow rename or deletion may complete after the user opened a new
    // editor, or began typing into the previous one.
    setInspector(current => {
      if (current?.file.path !== path) return current;
      return useStore.getState().sessions.find(s => s.id === sid)?.editing ? current : null;
    });
  }

  const onDelete = async (f: FileEntry) => {
    if (confirmDel !== f.path) {
      setConfirmDel(f.path);
      return;
    }
    setConfirmDel(null);
    try {
      // A link to a folder is removed as a link, never as a folder
      await api.sftpRemove(sid, f.path, f.is_dir && !f.is_symlink);
      closeRemovedPreview(f.path);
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
    if (!validName(name)) return showToast("Choose a valid folder name");
    try {
      await api.sftpMkdir(sid, joinRemote(fs.path, name));
      goto(fs.path);
    } catch (e) {
      showToast(errorMessage(e));
    }
  };

  const rows = fs.entries.filter((f) => hidden || !f.name.startsWith("."));
  const chosen = rows.filter((f) => selected.includes(f.path));
  const one = chosen.length === 1 ? chosen[0] : undefined;
  const current = { sid, entries: chosen };
  const refresh = (target = sid) => {
    const state = useStore.getState();
    const dir = state.files[target]?.path;
    if (dir && !state.files[target].loading) void state.listFiles(target, dir);
  };
  function inspect(file: FileEntry, mode: Inspect["mode"] = "preview") {
    if (useStore.getState().sessions.find(s => s.id === sid)?.editing)
      return showToast("Save or close the open editor first");
    if (file.is_dir || file.is_symlink) mode = "info";
    setInspector({ file, mode, files: mode === "info" && chosen.includes(file) ? chosen : [file] });
    setDiff(null);
  }
  function step(delta: number) {
    const list = rows.filter((f) => !f.is_dir && !f.is_symlink);
    if (!list.length) return;
    const next =
      list[(list.findIndex((f) => f.path === inspector?.file.path) + list.length + delta) % list.length];
    setSelected([next.path]);
    inspect(next);
  }
  function choose(f: FileEntry, e: React.MouseEvent) {
    panel.current?.focus({ preventScroll: true });
    setConfirmDel(null);
    const origin = rows.findIndex((v) => v.path === anchor.current);
    if (e.shiftKey && origin >= 0) {
      const end = rows.indexOf(f);
      setSelected(rows.slice(Math.min(origin, end), Math.max(origin, end) + 1).map((v) => v.path));
    } else {
      anchor.current = f.path;
      if (e.metaKey || e.ctrlKey)
        setSelected(selected.includes(f.path) ? selected.filter((p) => p !== f.path) : [...selected, f.path]);
      else {
        setSelected([f.path]);
        if (inspector && !active.editing && inspector.file.path !== f.path) inspect(f);
      }
    }
  }
  async function run(task: () => Promise<void>, dest = sid) {
    try {
      await task();
      refresh(dest);
    } catch (e) {
      showToast(errorMessage(e));
      refresh(dest);
    }
  }
  function copy() {
    if (!chosen.length) return;
    useFileLibrary.setState({ clipboard: current });
    showToast("Copied selection · paste into an SFTP folder");
  }
  function stage(op: "duplicate" | "tar" | "zip" | "extract" | "copy", dest = sid, source = current) {
    const target = files[dest]?.path;
    if (!target || !source.entries.length) return;
    void run(() => stageFiles(source, dest, target, op), dest);
  }
  function move(items: FileEntry[], folder: string) {
    if (active.editing) return showToast("Close the file editor before moving items");
    void run(async () => {
      for (const f of items) {
        if (f.path === folder || folder.startsWith(f.path + "/"))
          throw new Error("A folder cannot be moved into itself");
        await fileAction(sid, { kind: "move", path: f.path, to: joinRemote(folder, f.name) });
      }
      setSelected([]);
    });
  }
  // Native webview drag events are reserved for local uploads. Track internal
  // row drags separately so Windows and macOS use the same remote move path.
  function drag(e: React.MouseEvent, f: FileEntry) {
    if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || (e.target as Element).closest("button,input"))
      return;
    const x = e.clientX,
      y = e.clientY;
    const items = selected.includes(f.path) ? chosen : [f];
    let target: HTMLElement | null = null;
    const track = (ev: MouseEvent) => {
      target?.classList.remove("drop-target");
      target = null;
      if (Math.hypot(x - ev.clientX, y - ev.clientY) < 6) return;
      target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>("[data-folder]") ?? null;
      target?.classList.add("drop-target");
    };
    const end = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", track);
      track(ev);
      target?.classList.remove("drop-target");
      if (target?.dataset.folder && useStore.getState().activeId === sid && !document.querySelector(".modal-mask"))
        move(items, target.dataset.folder);
    };
    window.addEventListener("mousemove", track);
    window.addEventListener("mouseup", end, { once: true });
  }
  function follow(enable: boolean) {
    patchSession(sid, { follow: enable });
    const cwd = terminals.get(sid)?.cwd;
    if (!enable) return;
    if (cwd) goto(cwd);
    else {
      setPathInput(fs.path);
      showToast("Shell has not reported a folder via OSC 7. Enter its path manually.");
    }
  }
  function closePathEditor() {
    setPathInput(null);
    panel.current?.querySelector<HTMLElement>(".path-wrap .file-menu-trigger")?.focus({ preventScroll: true });
  }
  function insertCd() {
    if (!fs.path.startsWith("/") || /[\x00-\x1f\x7f-\x9f]/.test(fs.path)) return showToast("Invalid shell path");
    insertInTerminal(sid, "cd -- '" + fs.path.replaceAll("'", "'\\''") + "'");
  }
  async function resume(f: FileEntry) {
    const dest = await openDialog({ title: "Choose the local partial download" });
    if (typeof dest !== "string") return;
    const result = await ask({
      title: "Append to this partial file?",
      message:
        "The first and last 64 KiB of the partial file are checked. Only resume if you trust the rest of the file.",
      names: [f.path, dest],
      overwriteLabel: "Resume Download",
      destructive: false,
      allowSkip: false,
    });
    if (result === "overwrite") await api.sftpDownload(sid, f.path, dest, "resume");
  }
  async function compare(recursive=false) {
    const dir = await openDialog({ directory: true, title: "Compare with local folder" });
    if (typeof dir !== "string") return;
    if(recursive){
      const local=await provider(null).list(dir);
      compareFolders([{source:null,path:local.path},{source:sid,path:fs.path}]);
      return;
    }
    const result = await compareDirectory(dir, fs.entries);
    if (useStore.getState().files[sid]?.path === fs.path) setDiff(result);
  }
  async function deleteSelection() {
    const decision = await ask({
      title: "Delete permanently?",
      message: "Only empty folders can be deleted.",
      names: chosen.map(f => f.name),
      allowSkip: false,
      overwriteLabel: "Delete",
      destructive: true,
    });
    if (decision !== "overwrite") return;
    void run(async () => {
      for (const f of chosen) {
        await api.sftpRemove(sid, f.path, f.is_dir && !f.is_symlink);
        closeRemovedPreview(f.path);
      }
      setSelected([]);
    });
  }

  function keydown(e: React.KeyboardEvent) {
    if (e.defaultPrevented || menu || e.nativeEvent.isComposing ||
        (e.target as Element).closest("input,textarea,button,.inspector,[role=menu]")) return;
    const action = actionFor(e.nativeEvent, "files");
    const key = e.key.toLowerCase();
    if (action === "hidden") setHidden(!hidden);
    else if (action === "selectFiles") setSelected(rows.map((f) => f.path));
    else if (action === "copyFiles") copy();
    else if (action === "pasteFiles" && clipboard) stage("copy", sid, clipboard);
    else if (action === "duplicate" && chosen.length) stage("duplicate");
    else if (action === "info" && chosen.length) inspect(chosen[0], "info");
    else if (action === "rename" && one && !active.editing) setRename(one);
    else if (action === "preview" && one && !active.editing) inspector ? setInspector(null) : inspect(one);
    else if (key === "contextmenu" || (key === "f10" && e.shiftKey)) {
      const anchor = e.currentTarget.querySelector("tr.selected .col-name") ?? e.currentTarget;
      void contextMenu.open({ anchor, focus: "first" });
    } else if (key === "escape" && !active.editing) {
      setInspector(null);
      setDiff(null);
    } else if ((key === "arrowdown" || key === "arrowup") && rows.length) {
      const index = one ? rows.indexOf(one) : -1;
      const next = rows[Math.max(0, Math.min(rows.length - 1, index + (key === "arrowdown" ? 1 : -1)))];
      setSelected([next.path]);
      if (inspector && !active.editing) inspect(next);
      requestAnimationFrame(() =>
        panel.current?.querySelector("tr.selected")?.scrollIntoView({ block: "nearest" }),
      );
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // The toolbar grows from its button. A right-click opens the same actions at the pointer.
  const targets = sessions.filter(s => s.connected && !s.local && s.id !== sid);
  const fileActions = (
    <>
      {chosen.length > 1 && <GlassMenuItem onSelect={() => inspect(chosen[0],"info")}><Info /> Get Info</GlassMenuItem>}
      {chosen.length > 0 && chosen.length <= 4 && chosen.every(f => !f.is_dir && !f.is_symlink) &&
        <GlassMenuItem disabled={active.editing} onSelect={() => {
          setDiff(null);
          setInspector({ file:chosen[0], files:chosen, mode:"tail" });
        }}><FileText /> Live Tail</GlassMenuItem>}
      {one && (
        <>
          <GlassMenuItem onSelect={() => inspect(one)}>
            <Eye /> Quick Look {previewLabel && <GlassMenuShortcut>{previewLabel}</GlassMenuShortcut>}
          </GlassMenuItem>
          {!one.is_dir && !one.is_symlink && (
            <GlassMenuItem onSelect={() => inspect(one, "edit")}><FilePenLine /> Edit File</GlassMenuItem>
          )}
          <GlassMenuItem onSelect={() => inspect(one, "info")}><Info /> Get Info</GlassMenuItem>
          <GlassMenuItem disabled={active.editing} onSelect={() => setRename(one)}>
            <TextCursorInput /> Rename
          </GlassMenuItem>
          <GlassMenuItem onSelect={() => void onDownload(one)}><Download /> Download…</GlassMenuItem>
          {!one.is_dir && !one.is_symlink && (
            <GlassMenuItem onSelect={() => void resume(one).catch(e => showToast(errorMessage(e)))}>
              <FileDown /> Resume Download…
            </GlassMenuItem>
          )}
          {archiveFile(one)&&<GlassMenuItem onSelect={()=>browse({file:one,folder:{source:sid,path:fs.path}})}><FileArchive/> Browse archive</GlassMenuItem>}
          {/\.zip$/i.test(one.name) && (
            <GlassMenuItem onSelect={() => stage("extract")}><ArchiveRestore /> Extract ZIP</GlassMenuItem>
          )}
          <GlassMenuSeparator />
        </>
      )}
      {chosen.length > 0 && (
        <>
          <GlassMenuItem onSelect={copy}><Copy /> Copy {chosen.length > 1 ? chosen.length + " Items" : ""}</GlassMenuItem>
          <GlassMenuItem onSelect={() => stage("duplicate")}><CopyPlus /> Duplicate</GlassMenuItem>
          {targets.length > 0 && (
            <GlassMenuSub>
              <GlassMenuSubTrigger><Server /> Copy to Server…</GlassMenuSubTrigger>
              <GlassMenuSubContent className="glass-ui file-menu" aria-label="Copy to Server">
                {targets.map(s => {
                  const label = [s.title, files[s.id]?.path].filter(Boolean).join(" · ");
                  return (
                    <GlassMenuItem key={s.id} title={label} label={label} onSelect={() => stage("copy", s.id)}>
                      <Server /> <span className="file-menu-label">{label}</span>
                    </GlassMenuItem>
                  );
                })}
              </GlassMenuSubContent>
            </GlassMenuSub>
          )}
          <GlassMenuItem onSelect={()=>stage("tar")}><FileArchive/> Compress to TAR</GlassMenuItem>
          <GlassMenuItem onSelect={() => stage("zip")}><FileArchive /> Compress to ZIP</GlassMenuItem>
          <GlassMenuSeparator />
        </>
      )}
      <GlassMenuItem disabled={!clipboard} onSelect={() => clipboard && stage("copy", sid, clipboard)}>
        <ClipboardPaste /> Paste
      </GlassMenuItem>
      <GlassMenuItem onSelect={() => setMkdirOpen(true)}><FolderPlus /> New Folder…</GlassMenuItem>
      <GlassMenuItem onSelect={() => refresh()}><RefreshCw /> Refresh Folder</GlassMenuItem>
      <GlassMenuItem onSelect={()=>void compare(true).catch(e=>showToast(errorMessage(e)))}><GitCompare/> Compare and Sync…</GlassMenuItem>
      <GlassMenuItem onSelect={() => void compare().catch(e => showToast(errorMessage(e)))}>
        <GitCompare /> Compare Local Folder…
      </GlassMenuItem>
      <GlassMenuSeparator />
      <GlassMenuItem onSelect={() => setHidden(!hidden)}>
        {hidden ? <EyeOff /> : <Eye />} {hidden ? "Hide" : "Show"} Hidden Files
      </GlassMenuItem>
      <GlassMenuCheckboxItem value="edit" checked={editDefault} onCheckedChange={setEditDefault} closeOnSelect>
        <MousePointerClick /> Edit on Double-Click
      </GlassMenuCheckboxItem>
      {chosen.length > 0 && (
        <>
          <GlassMenuSeparator />
          <GlassMenuItem destructive disabled={active.editing} onSelect={() => void deleteSelection()}>
            <Trash2 /> Delete…
          </GlassMenuItem>
        </>
      )}
    </>
  );

  return (
    <>
    {archive&&<ArchiveBrowser archive={archive} close={()=>browse(undefined)} refresh={refresh}/>}
    {folders&&<FolderCompare roots={folders} close={()=>compareFolders(undefined)} refresh={refresh}/>}
    {dual && <Suspense fallback={shown && <div className="files-empty" role="status">Opening dual pane…</div>}>
      <DualPane sid={sid} ask={ask} visible={shown} full={full} close={() => setDual(false)} />
    </Suspense>}
    <div
      ref={panel}
      hidden={dual || sid !== activeId}
      tabIndex={0}
      onKeyDown={keydown}
      className={`files-card ${dragOver ? "drag-over" : ""} ${inspector && expanded ? "expanded" : ""}`}
    >
      <div className="files-toolbar">
        {!full && (
          <AppButton quiet
            className="file-label"
            aria-pressed={treeOpen}
            aria-label={treeOpen ? "Hide folder tree" : "Show folder tree"}
            title={treeOpen ? "Hide folder tree" : "Show folder tree"}
            onClick={() => {
              localStorage.setItem("linuxssh.filetree", treeOpen ? "0" : "1");
              setTreeOpen(!treeOpen);
            }}
          >
            <PanelLeft size={17} />
            <span>Folders</span>
          </AppButton>
        )}
        <div className="path-wrap">
          <div className="folder-history" role="group" aria-label="Folder history">
            <AppButton quiet
              className="icon-btn"
              title="Back"
              disabled={!fs.back?.length || fs.loading}
              onClick={() => goto(fs.back![fs.back!.length - 1], "back")}
            >
              <ChevronLeft size={17} />
            </AppButton>
            <AppButton quiet
              className="icon-btn"
              title="Forward"
              disabled={!fs.forward?.length || fs.loading}
              onClick={() => goto(fs.forward![fs.forward!.length - 1], "forward")}
            >
              <ChevronRight size={17} />
            </AppButton>
          </div>
          <div ref={crumbsRef} className="crumbs">
            <button type="button" className="crumb" title="Root folder" data-folder="/" onClick={() => goto("/")}>
              <FolderIcon />
              {!crumbs.length && "/"}
            </button>
            {crumbs.map((c, i) => {
              const path = "/" + crumbs.slice(0, i + 1).join("/");
              return (
                <span key={path} className="crumb-wrap">
                  {i > 0 && <ChevronRight size={13} />}
                  <button type="button"
                    className={`crumb ${i === crumbs.length - 1 ? "current" : ""}`}
                    title={path}
                    aria-current={i === crumbs.length - 1 ? "location" : undefined}
                    data-folder={path}
                    onClick={() => goto(path)}
                  >
                    {c}
                  </button>
                </span>
              );
            })}
          </div>
          <div className="glass-ui file-menu-control">
            <GlassDropdownMenu {...menuProps("path")}>
              <GlassDropdownMenuTrigger className="file-menu-trigger" title="Path options" aria-label="Path options">
                <ChevronDown />
              </GlassDropdownMenuTrigger>
              <GlassDropdownMenuContent className="file-menu path-menu" aria-label="Path options">
                <GlassDropdownMenuItem onSelect={() => setPathInput(fs.path)}>
                  <FolderOpen /> Go to Folder…
                </GlassDropdownMenuItem>
                <GlassDropdownMenuItem onSelect={() => goto(parentDir(fs.path))}>
                  <ArrowUp /> Parent Folder
                </GlassDropdownMenuItem>
                <GlassDropdownMenuItem onSelect={() => toggle(active.hostId, fs.path)}>
                  <Star /> {bookmarks.includes(fs.path) ? "Remove Bookmark" : "Bookmark Folder"}
                </GlassDropdownMenuItem>
                <GlassDropdownMenuSeparator />
                <GlassDropdownMenuItem onSelect={() => follow(true)}>
                  <FolderSync /> Sync to Shell Folder
                </GlassDropdownMenuItem>
                <GlassDropdownMenuItem onSelect={insertCd}>
                  <SquareTerminal /> Insert cd in Terminal
                </GlassDropdownMenuItem>
                {bookmarks.length > 0 && <GlassDropdownMenuSeparator />}
                {bookmarks.map(path => (
                  <GlassDropdownMenuItem key={path} title={path} label={path} onSelect={() => goto(path)}>
                    <Folder /> <span className="file-menu-label">{path}</span>
                  </GlassDropdownMenuItem>
                ))}
              </GlassDropdownMenuContent>
            </GlassDropdownMenu>
          </div>
        </div>
        <div className="files-actions">
          <DraftMenu scope={scope} visible={visible} ask={ask} recover={draft => {
            if (active.editing) return showToast("Save or close the open editor first");
            setDiff(null);
            setInspector({ file: draft.file, mode: "edit", recovery: draft });
            setExpanded(true);
          }} />
          <AppButton quiet
            className="follow"
            title="Follow Shell"
            aria-pressed={!!active.follow}
            onClick={() => follow(!active.follow)}
          >
            <Link2 size={16} />
            <span>Follow Shell</span>
          </AppButton>
          <AppButton quiet className="icon-btn optional" title="Search remote files" disabled={!active.connected}
            onClick={() => useStore.getState().openTool({ kind:"remoteSearch", sid })}><Search size={16}/></AppButton>
          <AppButton quiet className="icon-btn optional" title="Refresh" onClick={() => refresh()}>
            <RefreshCw size={15} />
          </AppButton>
          <AppButton quiet className="icon-btn optional" title="New folder" onClick={() => setMkdirOpen(true)}>
            <FolderPlus size={16} />
          </AppButton>
          <div className="glass-ui upload-group">
            <GlassDropdownMenu {...menuProps("upload")}>
              <GlassButtonGroup aria-label="Upload controls">
                <GlassButtonGroupItem title="Upload files" aria-label="Upload files" onClick={onUpload}>
                  <Upload size={15} />
                  <span className="upload-label">Upload</span>
                </GlassButtonGroupItem>
                <GlassButtonGroupSeparator />
                <GlassDropdownMenuTrigger asChild>
                  <GlassButtonGroupItem title="Upload options" aria-label="Upload options">
                    <ChevronDown size={13} />
                  </GlassButtonGroupItem>
                </GlassDropdownMenuTrigger>
              </GlassButtonGroup>
              <GlassDropdownMenuContent className="file-menu upload-menu" aria-label="Upload options">
                <GlassDropdownMenuItem onSelect={() => void onUploadDir()}>
                  <Folder /> Upload Folder…
                </GlassDropdownMenuItem>
              </GlassDropdownMenuContent>
            </GlassDropdownMenu>
          </div>
          <div className="glass-ui file-menu-control">
            <GlassMenu {...menuProps("actions")}>
              <GlassMenuTrigger className="file-menu-trigger" title="File actions" aria-label="File actions">
                <Ellipsis />
              </GlassMenuTrigger>
              <GlassMenuContent className="file-menu" aria-label="File actions" align="end">
                {fileActions}
              </GlassMenuContent>
            </GlassMenu>
            <Menu controller={contextMenu} {...menuProps("context")}>
              <GlassMenuSubContent className="glass-ui file-menu" aria-label="File actions"
                side="right" sideOffset={2} alignOffset={0}>
                {fileActions}
              </GlassMenuSubContent>
            </Menu>
          </div>
          <div className="file-layout" role="group" aria-label="SFTP layout">
            <AppButton quiet className="icon-btn" title="Dual pane" aria-pressed={false}
              onClick={() => setDual(true)}><Columns2 size={17}/></AppButton>
            <AppButton quiet
              className={full ? "icon-btn" : "icon-btn expand-files"}
              title={full ? "Dock SFTP" : "Open in SFTP tab"}
              onClick={() => setFilesMode(full ? "dock" : "tab")}
            >
              {full ? <PanelBottom size={17} /> : <SquareArrowOutUpRight size={16} />}
            </AppButton>
            <AppButton quiet className="icon-btn" title="Hide SFTP" onClick={() => setFilesMode("hidden")}>
              <X size={17} />
            </AppButton>
          </div>
        </div>
      </div>
      {pathInput !== null && (
        <form
          className="folder-entry"
          onSubmit={e => {
            e.preventDefault();
            if (!pathInput) return;
            goto(pathInput);
            closePathEditor();
          }}
          onKeyDown={e => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              closePathEditor();
            }
          }}
        >
          <label className="folder-field">
            <FolderOpen size={17} aria-hidden="true" />
            <input autoFocus aria-label="Remote folder" spellCheck={false} autoComplete="off"
              placeholder="Enter a remote folder path" value={pathInput}
              onChange={e => setPathInput(e.target.value)} />
          </label>
          <AppButton type="submit" className="btn-primary" disabled={!pathInput}>Go</AppButton>
          <AppButton type="button" className="icon-btn" title="Cancel path entry" onClick={closePathEditor}>
            <X size={16} />
          </AppButton>
        </form>
      )}
      {mkdirOpen && (
        <div className="folder-entry">
          <label className="folder-field">
            <FolderPlus size={17} aria-hidden="true" />
            <input
              aria-label="New folder name"
              ref={mkdirRef}
              value={mkdirName}
              placeholder="New folder name, press Enter to create"
              onChange={(e) => setMkdirName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitMkdir();
                if (e.key === "Escape") {
                  setMkdirOpen(false);
                  setMkdirName("");
                }
              }}
              onBlur={submitMkdir}
            />
          </label>
        </div>
      )}

      <div className="files-body">
        {treeOpen && !full && (
          <>
            <FileTree key={sid} sid={sid} currentPath={fs.path} onNavigate={goto} width={treeW} hidden={hidden} />
            <div className="ft-grip" title="Drag to resize the folder tree" onMouseDown={startTreeDrag}>
              <div className="ft-grip-line" />
            </div>
          </>
        )}
        <MenuContextTrigger
          controller={contextMenu}
          className="files-scroll"
          onContextMenu={(e) => {
            if (!(e.target as Element).closest("tbody tr")) setSelected([]);
          }}
        >
          {fs.loading && <div className="files-hint">Loading…</div>}
          {fs.error && (
            <div className="files-hint error">
              {fs.error}
              <AppButton className="btn-mini" onClick={() => goto(fs.path)}>
                Retry
              </AppButton>
            </div>
          )}
          {!fs.loading && !fs.error && (
            <table className="files-table">
              <thead>
                <tr>
                  <th className="col-name">Name</th>
                  <th className="col-size">Size</th>
                  <th className="col-type">Kind</th>
                  <th className="col-time">Modified</th>
                  <th className="col-perm">Permissions</th>
                  <th className="col-owner" title="User ID (group ID)">
                    Owner
                  </th>
                  <th className="col-act" />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="files-hint">
                      Empty folder
                    </td>
                  </tr>
                )}
                {rows.map((f) => (
                  <tr
                    key={f.path}
                    className={selected.includes(f.path) ? "selected" : ""}
                    data-folder={f.is_dir ? f.path : undefined}
                    onMouseDown={(e) => drag(e, f)}
                    onContextMenu={() => {
                      if (!selected.includes(f.path)) setSelected([f.path]);
                    }}
                    onClick={(e) => choose(f, e)}
                    onDoubleClick={() => openEntry(f)}
                  >
                    <td className="col-name">
                      <span className="file-icon">{f.is_dir ? <FolderIcon /> : <FileIcon />}</span>
                      {rename?.path === f.path ? (
                        <input
                          aria-label="Rename"
                          autoFocus
                          defaultValue={f.name}
                          onFocus={(e) => e.target.select()}
                          onBlur={() => setRename(undefined)}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") setRename(undefined);
                            if (e.key !== "Enter") return;
                            const name = e.currentTarget.value;
                            if (!validName(name)) return showToast("Choose a valid file name");
                            setRename(undefined);
                            if (name !== f.name)
                              void run(async () => {
                                await fileAction(sid, {
                                  kind: "move",
                                  path: f.path,
                                  to: joinRemote(fs.path, name),
                                });
                                closeRemovedPreview(f.path);
                                setSelected(current => current.length === 1 && current[0] === f.path
                                  ? [joinRemote(fs.path, name)] : current);
                              });
                          }}
                        />
                      ) : (
                        <span
                          className={`file-name ${f.is_symlink ? "is-link" : ""}`}
                          title={f.is_symlink ? "Symbolic link" : undefined}
                        >
                          {f.name}
                        </span>
                      )}
                    </td>
                    <td className="col-size">{f.is_dir ? "—" : fmtSize(f.size)}</td>
                    <td className="col-type">{f.is_symlink ? "Link" : f.is_dir ? "Folder" : "File"}</td>
                    <td className="col-time">{fmtTime(f.mtime)}</td>
                    <td className="col-perm mono">{fmtPerm(f.perm, f.is_dir, f.is_symlink)}</td>
                    <td className="col-owner" title={`Group ${f.gid}`}>
                      {f.uid}
                      {f.uid !== f.gid ? ` (${f.gid})` : ""}
                    </td>
                    <td className="col-act" onClick={(e) => e.stopPropagation()}>
                      {confirmDel !== f.path && !f.is_dir && (
                        <AppButton quiet
                          className="icon-btn preview-btn"
                          title={previewLabel ? `Quick Look (${previewLabel})` : "Quick Look"}
                          onClick={() => {
                            setSelected([f.path]);
                            inspect(f);
                          }}
                        >
                          <Eye size={14} />
                        </AppButton>
                      )}
                      {confirmDel !== f.path && (
                        <AppButton quiet
                          className="icon-btn"
                          title={f.is_dir ? "Download folder" : "Download"}
                          onClick={() => onDownload(f)}
                        >
                          <svg
                            width="13"
                            height="13"
                            viewBox="0 0 16 16"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                          >
                            <path d="M8 2.5v9M4 8l4 4 4-4M2.5 13.5h11" />
                          </svg>
                        </AppButton>
                      )}
                      <AppButton quiet
                        className={confirmDel === f.path ? "btn-mini danger" : "icon-btn"}
                        title={confirmDel === f.path ? "Click again to confirm deletion" : "Delete"}
                        disabled={active.editing}
                        onClick={() => onDelete(f)}
                      >
                        {confirmDel === f.path ? (
                          <span className="confirm-text">Delete?</span>
                        ) : (
                          <svg
                            width="13"
                            height="13"
                            viewBox="0 0 16 16"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.3"
                          >
                            <path d="M2.5 4h11M6.5 4V2.5h3V4M4 4l.7 9.5h6.6L12 4" />
                          </svg>
                        )}
                      </AppButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </MenuContextTrigger>
        {inspector && (
          <Inspector
            key={JSON.stringify([inspector.file.path, inspector.mode, inspector.recovery?.id, inspector.files?.map(f=>f.path)])}
            scope={scope}
            item={inspector}
            sid={sid}
            ask={ask}
            expanded={expanded}
            expand={() => setExpanded(!expanded)}
            step={step}
            refresh={() => refresh()}
            visible={visible}
            close={() => {
              setInspector(null);
              panel.current?.focus();
            }}
          />
        )}
        {diff && (
          <div className="directory-diff">
            <header>
              Folder comparison · top level, size and modified time
              <AppButton title="Close comparison" className="icon-btn" onClick={() => setDiff(null)}>
                <X size={16} />
              </AppButton>
            </header>
            {!diff.length && <p>No metadata differences found.</p>}
            {diff.map(([name, label]) => (
              <div key={name}>
                <span>{name}</span>
                <span>{label}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {dragOver && <div className="drop-mask">Drop to upload to {fs.path}</div>}
    </div>
    </>
  );
}
