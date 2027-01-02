import { AppButton } from "./AppButton";
import { useDesktopMenu } from "./useDesktopMenu";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, Check, ChevronDown, ChevronLeft, ChevronRight, Pencil, Square, CodeXml, File, FolderOpen, Maximize2, Minimize2, MousePointer2, X } from "lucide-react";
import { useStore } from "../store";
import { errorMessage } from "../errors";
import { fileAction, localFiles, type ReadResult, type Stage } from "../fileTools";
import { fmtSize } from "../util";
import { actionFor } from "../shortcuts";
import type { FileEntry } from "../types";
import type { Ask } from "./ConflictDialog";
import {
  GlassDropdownMenu, GlassDropdownMenuContent, GlassDropdownMenuItem, GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
} from "./liquid-glass/glass-dropdown-menu";
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from "./liquid-glass/glass-button-group";
import Permissions from "./Permissions";
import LiveTail from "./LiveTail";
import SourceView from "./SourceView";
import DraftComparison from "./DraftComparison";
import { useDraftRecovery, type LocalDraft } from "../drafts";

export type Inspect = { file: FileEntry; files?: FileEntry[]; mode: "preview" | "edit" | "info" | "tail"; recovery?: LocalDraft };
type Props = {
  sid: string;
  scope: string;
  item: Inspect;
  ask: Ask;
  visible: boolean;
  close: () => void;
  step: (delta: number) => void;
  refresh: () => void;
  expanded: boolean;
  expand: () => void;
};

export default function Inspector({ sid, scope, item, ask, visible, close, step, refresh, expanded, expand }: Props) {
  const { file: f, mode, recovery } = item;
  const [data, setData] = useState<ReadResult>();
  const [draft, setDraft] = useState(recovery?.text ?? "");
  // Keep the original revision until the user explicitly accepts a merge.
  const [compareBase, setCompareBase] = useState<string>();
  const [edit, setEdit] = useState(mode === "edit");
  const [tail, setTail] = useState(mode === "tail");
  const [polling, setPolling] = useState(false);
  useEffect(() => {
    if (!tail) return;
    useStore.getState().patchSession(sid, { tailFiles: item.files ?? [f] });
    return () => useStore.getState().patchSession(sid, { tailFiles: undefined });
  }, [sid, tail, item]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { menu, setMenu } = useDesktopMenu<boolean>(false);
  const [external, setExternal] = useState("");
  const [reload, setReload] = useState(0);
  const [width, setWidth] = useState(48);
  const restoringDraft = useRef(!!recovery);
  const recovering = restoringDraft.current && !data;
  const dirty = !!compareBase || (!!data?.revision && data.content !== draft);
  const locked = dirty || saving || !!external || recovering;
  const local = useDraftRecovery(sid, scope, f, recovery, compareBase ?? data?.revision, draft, dirty);
  const extension = f.name.split(".").pop()!.toLowerCase();
  const scroll = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const toast = useStore((s) => s.showToast);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    useStore.getState().patchSession(sid, { editing: locked });
    return () => useStore.getState().patchSession(sid, { editing: false });
  }, [locked, sid]);
  useEffect(() => {
    if (mode === "info" || (tail && (!visible || !polling))) return;
    let cancelled = false, retryMs = 2000, timer: number;
    const load = async () => {
      try {
        const value = await fileAction<ReadResult>(sid, { kind: "read", path: f.path, tail });
        if (cancelled) return;
        if (recovery && restoringDraft.current) {
          if (!value.revision || value.content === undefined) {
            setError("The remote file is no longer editable. Your local draft is available to copy.");
            return;
          }
          if (recovery.revision !== value.revision && recovery.text !== value.content)
            setCompareBase(recovery.revision);
          restoringDraft.current = false;
        } else setDraft(value.content ?? "");
        setData(value);
        setError("");
        retryMs = 2000;
        if (tail) timer = window.setTimeout(load, retryMs);
      } catch (e) {
        if (cancelled) return;
        setError(errorMessage(e));
        if (tail) {
          timer = window.setTimeout(load, retryMs);
          retryMs = Math.min(30000, retryMs * 2);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sid, f.path, mode, tail, polling, tail && visible, reload, recovery]);

  async function save(text = draft) {
    if (!data?.revision || saving || compareBase) return;
    setSaving(true);
    try {
      const result = await fileAction<{ revision: string; warning?: string }>(sid, {
        kind: "save",
        path: f.path,
        revision: data.revision,
        content: text,
      });
      if (!alive.current) return;
      setData({ revision: result.revision, content: text });
      setError("");
      toast(result.warning || `Saved ${f.name}`);
      refresh();
    } catch (e) {
      const message = errorMessage(e);
      if (message.startsWith("The remote file changed.")) {
        try {
          const remote = await fileAction<ReadResult>(sid, { kind: "read", path: f.path });
          if (!alive.current) return;
          if (remote.revision && remote.content !== undefined && remote.revision !== data.revision) {
            setCompareBase(data.revision);
            setData(remote);
            setError(external ? "The remote file changed. Stop syncing to review your draft." : "");
            return;
          }
        } catch (readError) {
          setError(message + " " + errorMessage(readError));
          return;
        }
      }
      setError(message);
    } finally {
      setSaving(false);
    }
  }
  async function startExternal(editor: string) {
    if (!data?.revision || locked) return;
    const choice = await ask({
      title: "Edit a temporary copy?",
      message:
        "Each save in the external editor uploads to this server until you stop syncing. Open only trusted source files.",
      names: [f.path],
      allowSkip: false,
      overwriteLabel: "Open and Sync",
      destructive: false,
    });
    if (choice !== "overwrite" || !alive.current) return;
    setSaving(true);
    let id = "";
    try {
      id = (await localFiles<Stage>({ kind: "prepare", names: [] })).id;
      await localFiles({ kind: "launch", id, editor, extension, content: draft });
      if (alive.current) {
        setEdit(false);
        setExternal(id);
        id = "";
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      if (id) void localFiles({ kind: "release", id });
      setSaving(false);
    }
  }
  useEffect(
    () => () => {
      if (external) void localFiles({ kind: "release", id: external });
    },
    [external],
  );
  useEffect(() => {
    if (!external || saving || error || compareBase) return;
    let cancelled = false;
    let candidate: string | undefined;
    let polling = false;
    const timer = window.setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const content = await localFiles<string>({ kind: "poll", id: external, extension });
        if (cancelled) return;
        if (content !== draft && content === candidate) {
          clearInterval(timer);
          setDraft(content);
          await save(content);
        }
        candidate = content;
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      } finally {
        polling = false;
      }
    }, 900);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [external, saving, error, draft, extension, data, compareBase]);
  async function enableRecovery() {
    const choice = await ask({
      title: "Keep a local draft?",
      message: "This file and path will be saved in plain text on this device as you edit. Avoid sensitive files. " +
        "Drafts stay out of Folder Sync and are removed when saved to the server or discarded.",
      names: [f.path],
      allowSkip: false,
      overwriteLabel: "Enable recovery",
      destructive: false,
    });
    if (choice === "overwrite" && alive.current) local.enable();
  }
  async function discard(action: () => void) {
    if (saving) return;
    if (
      locked &&
      (await ask({
        title: external ? "Stop syncing and remove the temporary copy?" : "Discard your edits?",
        message: external
          ? "Save your work elsewhere first. Any pending edits in the other app will be lost."
          : local.enabled ? "Your changes and the recovery copy on this device will be removed."
            : "Your changes have not been uploaded.",
        names: [f.name],
        allowSkip: false,
        overwriteLabel: external ? "Stop Syncing" : "Discard",
        destructive: true,
      })) !== "overwrite"
    )
      return;
    if (local.clear()) action();
  }
  function resize(e: React.MouseEvent) {
    e.preventDefault();
    const box = scroll.current!.parentElement!.getBoundingClientRect();
    const move = (ev: MouseEvent) =>
      setWidth(Math.max(30, Math.min(72, (100 * (box.right - ev.clientX)) / box.width)));
    const end = () => {
      document.body.classList.remove("resizing-h");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
    };
    document.body.classList.add("resizing-h");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
  }
  const editable = !!data?.revision && !tail;
  const comparing = !!compareBase && !external;
  useEffect(() => {
    if (!visible || locked) setMenu(false);
  }, [visible, locked]);
  return (
    <div
      ref={scroll}
      className={`inspector ${expanded || comparing ? "wide" : ""}`}
      style={{ width: width + "%" }}
      onKeyDown={(e) => {
        if (menu || e.defaultPrevented) return;
        e.stopPropagation();
        if (e.key === "Escape") void discard(close);
        if (actionFor(e.nativeEvent, "editor") === "save") {
          e.preventDefault();
          if (dirty && !external) void save();
        }
      }}
    >
      {!expanded && !comparing && <div className="inspect-grip" onMouseDown={resize} title="Resize preview" />}
      <header>
        <File size={15} />
        <strong title={f.path}>
          {dirty ? "● " : ""}
          {item.files && item.files.length > 1 && (tail || mode === "info") ? item.files.length + " items" : f.name}
        </strong>
        {editable && !external && !comparing && (
          <div className="glass-ui file-menu-control">
            <GlassDropdownMenu over="center" open={menu} onOpenChange={setMenu}>
              <GlassButtonGroup size="sm" aria-label="File editing" data-unsaved={edit && dirty || undefined}>
                <GlassButtonGroupItem className="preview-edit" disabled={saving || (edit && !dirty)}
                  onClick={() => edit ? void save() : setEdit(true)}>
                  {edit ? <Check /> : <Pencil />} {saving ? "Saving…" : edit ? "Save" : "Edit"}
                </GlassButtonGroupItem>
                <GlassButtonGroupSeparator />
                <GlassDropdownMenuTrigger asChild>
                  <GlassButtonGroupItem title="Open in external editor" aria-label="Open in external editor" disabled={locked}>
                    <ChevronDown />
                  </GlassButtonGroupItem>
                </GlassDropdownMenuTrigger>
              </GlassButtonGroup>
              <GlassDropdownMenuContent className="file-menu editor-menu" aria-label="Open in external editor">
                <GlassDropdownMenuItem onSelect={() => void startExternal("vscode")}>
                  <CodeXml /> Visual Studio Code
                </GlassDropdownMenuItem>
                <GlassDropdownMenuItem onSelect={() => void startExternal("cursor")}>
                  <MousePointer2 /> Cursor
                </GlassDropdownMenuItem>
                <GlassDropdownMenuSeparator />
                <GlassDropdownMenuItem onSelect={() => void startExternal("choose")}>
                  <FolderOpen /> Choose Editor…
                </GlassDropdownMenuItem>
              </GlassDropdownMenuContent>
            </GlassDropdownMenu>
          </div>
        )}
        {external && (
          <AppButton className="btn-mini" onClick={() => void discard(() => {
            setExternal("");
            setEdit(true);
            if (compareBase) setError("");
          })}>
            Stop Syncing
          </AppButton>
        )}
        <div className="preview-window-actions">
          {!comparing && <AppButton quiet className="icon-btn" title={expanded ? "Restore preview" : "Expand preview"} onClick={expand}>
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </AppButton>}
          <AppButton quiet className="icon-btn" title="Close preview" onClick={() => void discard(close)}>
            <X />
          </AppButton>
        </div>
      </header>
      {local.failure && <div className="inspect-error" role="alert">{local.failure}</div>}
      {error && (
        <div className="inspect-error">
          {error}
          {mode !== "info" && !external && !recovering && (
            <AppButton
              className="btn-mini"
              onClick={() =>
                void discard(() => {
                  setData(undefined);
                  setCompareBase(undefined);
                  setReload((r) => r + 1);
                })
              }
            >
              Reload
            </AppButton>
          )}
        </div>
      )}
      {tail && !polling ? (
        <LiveTail sid={sid} files={item.files ?? [f]} shown={visible} stop={()=>setTail(false)}
          fallback={()=>setPolling(true)} />
      ) : mode === "info" ? (
        <Permissions files={item.files ?? [f]} sid={sid} ask={ask} close={close}
          refresh={refresh} saving={saving} setSaving={setSaving} />
      ) : (
        <>
          {data?.image && <img src={data.image} alt={f.name} />}
          {recovering && error && <textarea className="draft-copy" readOnly aria-label="Local draft" value={draft} />}
          {comparing && data?.content !== undefined ? (
            <DraftComparison remote={data.content} local={draft} change={setDraft}
              accept={() => { setCompareBase(undefined); setEdit(true); }} />
          ) : data?.content !== undefined && (
            <SourceView
              text={draft}
              extension={extension}
              tail={tail}
              change={
                editable && edit && !external
                  ? (value) => setDraft(data.content?.includes("\r\n") ? value.replaceAll("\n", "\r\n") : value)
                  : undefined
              }
            />
          )}
          {!data && !error && <div className="files-hint">Loading…</div>}
          <footer>
            <div className="glass-ui preview-navigation">
              <GlassButtonGroup size="sm" aria-label="File navigation">
                <GlassButtonGroupItem title="Previous file" aria-label="Previous file" disabled={locked} onClick={() => step(-1)}>
                  <ChevronLeft />
                </GlassButtonGroupItem>
                <GlassButtonGroupSeparator />
                <GlassButtonGroupItem title="Next file" aria-label="Next file" disabled={locked} onClick={() => step(1)}>
                  <ChevronRight />
                </GlassButtonGroupItem>
              </GlassButtonGroup>
            </div>
            <span>
              {local.enabled && !local.failure
                ? "Saved locally"
                : external
                ? "External editor"
                : tail
                  ? error ? "Retrying…" : data ? "Live · last 64 KiB" : "Connecting…"
                  : data?.truncated
                    ? "Partial preview · read only"
                    : fmtSize(f.size)}
            </span>
            {scope && dirty && !external && !local.enabled &&
              <AppButton className="btn-mini" disabled={saving} onClick={enableRecovery}>Keep local draft</AppButton>}
            {local.enabled && !local.failure &&
              <AppButton className="btn-mini" disabled={saving} onClick={close}>Keep &amp; Close</AppButton>}
            {(tail || data?.content !== undefined) && !locked && (
              <AppButton
                quiet
                className="btn-mini preview-tail"
                onClick={() => {
                  setEdit(false);
                  setData(undefined);
                  setError("");
                  setPolling(false);
                  setTail(!tail);
                }}
              >
                {tail ? <Square size={13} /> : <Activity size={15} />} {tail ? "Stop Tail" : "Live Tail"}
              </AppButton>
            )}
          </footer>
        </>
      )}
    </div>
  );
}
