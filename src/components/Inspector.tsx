import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, File, Maximize2, Minimize2, X, ExternalLink } from "lucide-react";
import { useStore } from "../store";
import { errorMessage } from "../errors";
import { fileAction, localFiles, type ReadResult, type Stage } from "../fileTools";
import { fmtPerm, fmtSize, fmtTime } from "../util";
import { actionFor } from "../shortcuts";
import type { FileEntry } from "../types";
import type { Ask } from "./ConflictDialog";
import Popover, { below, type Anchor } from "./Popover";
import SourceView from "./SourceView";

export type Inspect = { file: FileEntry; mode: "preview" | "edit" | "info" | "tail" };
type Props = {
  sid: string;
  item: Inspect;
  ask: Ask;
  visible: boolean;
  close: () => void;
  step: (delta: number) => void;
  refresh: () => void;
  expanded: boolean;
  expand: () => void;
};

export default function Inspector({ sid, item, ask, visible, close, step, refresh, expanded, expand }: Props) {
  const { file: f, mode } = item;
  const [data, setData] = useState<ReadResult>();
  const [draft, setDraft] = useState("");
  const [edit, setEdit] = useState(mode === "edit");
  const [tail, setTail] = useState(mode === "tail");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [menu, setMenu] = useState<Anchor | null>(null);
  const [external, setExternal] = useState("");
  const [reload, setReload] = useState(0);
  const [width, setWidth] = useState(48);
  const dirty = !!data?.revision && data.content !== draft;
  const locked = dirty || saving || !!external;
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
  useEffect(() => {
    useStore.getState().patchSession(sid, { editing: locked });
    return () => useStore.getState().patchSession(sid, { editing: false });
  }, [locked, sid]);
  useEffect(() => {
    if (mode === "info" || (tail && !visible)) return;
    let cancelled = false,
      timer: number;
    const load = async () => {
      try {
        const value = await fileAction<ReadResult>(sid, { kind: "read", path: f.path, tail });
        if (cancelled) return;
        setData(value);
        setDraft(value.content ?? "");
        setError("");
        if (tail) timer = window.setTimeout(load, 2000);
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      }
    };
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sid, f.path, mode, tail, tail && visible, reload]);

  async function save(text = draft) {
    if (!data?.revision || saving) return;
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
      setError(errorMessage(e));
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
    if (!external || saving || error) return;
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
  }, [external, saving, error, draft, extension, data]);
  async function discard(action: () => void) {
    if (saving) return;
    if (
      locked &&
      (await ask({
        title: external ? "Stop syncing and remove the temporary copy?" : "Discard your edits?",
        message: external
          ? "Save your work elsewhere first. Any pending edits in the other app will be lost."
          : "Your changes have not been uploaded.",
        names: [f.name],
        allowSkip: false,
        overwriteLabel: external ? "Stop Syncing" : "Discard",
      })) !== "overwrite"
    )
      return;
    action();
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
  const [perm, setPerm] = useState((f.perm & 0o7777).toString(8).padStart(3, "0"));
  const [uid, setUid] = useState(String(f.uid)),
    [gid, setGid] = useState(String(f.gid));
  const editable = !!data?.revision && !tail;
  useEffect(() => {
    if (!visible) setMenu(null);
  }, [visible]);
  return (
    <div
      ref={scroll}
      className={`inspector ${expanded ? "wide" : ""}`}
      style={{ width: width + "%" }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") void discard(close);
        if (actionFor(e.nativeEvent, "editor") === "save") {
          e.preventDefault();
          if (dirty && !external) void save();
        }
      }}
    >
      {!expanded && <div className="inspect-grip" onMouseDown={resize} title="Resize preview" />}
      <header>
        <File size={15} />
        <strong title={f.path}>
          {dirty ? "● " : ""}
          {f.name}
        </strong>
        {editable && !external && (
          <>
            <button
              className="icon-btn"
              title="Open in external editor"
              disabled={locked}
              onClick={(e) => setMenu(below(e.currentTarget))}
            >
              <ExternalLink />
            </button>
            <Popover at={menu} close={() => setMenu(null)}>
              <button onClick={() => void startExternal("vscode")}>Visual Studio Code</button>
              <button onClick={() => void startExternal("cursor")}>Cursor</button>
              <button onClick={() => void startExternal("choose")}>Choose Editor…</button>
            </Popover>
            <button
              className="btn-mini"
              disabled={saving || (edit && !dirty)}
              onClick={() => (edit ? void save() : setEdit(true))}
            >
              {edit ? "Save" : "Edit"}
            </button>
          </>
        )}
        {external && (
          <button className="btn-mini" onClick={() => void discard(() => setExternal(""))}>
            Stop Syncing
          </button>
        )}
        <button className="icon-btn" title={expanded ? "Restore preview" : "Expand preview"} onClick={expand}>
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </button>
        <button className="icon-btn" title="Close preview" onClick={() => void discard(close)}>
          <X />
        </button>
      </header>
      {error && (
        <div className="inspect-error">
          {error}
          {mode !== "info" && !external && (
            <button
              className="btn-mini"
              onClick={() =>
                void discard(() => {
                  setData(undefined);
                  setReload((r) => r + 1);
                })
              }
            >
              Reload
            </button>
          )}
        </div>
      )}
      {mode === "info" ? (
        <form
          className="file-info"
          onSubmit={async (e) => {
            e.preventDefault();
            setSaving(true);
            try {
              const owner = +uid !== f.uid || +gid !== f.gid ? { uid: +uid, gid: +gid } : {};
              await fileAction(sid, { kind: "attributes", path: f.path, mode: parseInt(perm, 8), ...owner });
              refresh();
              close();
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setSaving(false);
            }
          }}
        >
          <span>
            {fmtSize(f.size)} · {fmtTime(f.mtime)} · {fmtPerm(f.perm, f.is_dir, f.is_symlink)}
          </span>
          <span>{f.path}</span>
          {!f.is_symlink && (
            <div>
              <label>
                Mode
                <input value={perm} pattern="[0-7]{3,4}" required onChange={(e) => setPerm(e.target.value)} />
              </label>
              <label>
                UID
                <input value={uid} pattern="[0-9]+" required onChange={(e) => setUid(e.target.value)} />
              </label>
              <label>
                GID
                <input value={gid} pattern="[0-9]+" required onChange={(e) => setGid(e.target.value)} />
              </label>
              <button className="btn-mini" disabled={saving}>
                Apply
              </button>
            </div>
          )}
        </form>
      ) : (
        <>
          {data?.image && <img src={data.image} alt={f.name} />}
          {data?.content !== undefined && (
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
            <button className="icon-btn" title="Previous file" disabled={locked} onClick={() => step(-1)}>
              <ChevronLeft />
            </button>
            <button className="icon-btn" title="Next file" disabled={locked} onClick={() => step(1)}>
              <ChevronRight />
            </button>
            <span>
              {external
                ? "External editor"
                : tail
                  ? "Live · last 64 KiB"
                  : data?.truncated
                    ? "Partial preview · read only"
                    : fmtSize(f.size)}
            </span>
            {data?.content !== undefined && !locked && (
              <button
                className="btn-mini"
                onClick={() => {
                  setEdit(false);
                  setData(undefined);
                  setTail(!tail);
                }}
              >
                {tail ? "Stop Tail" : "Live Tail"}
              </button>
            )}
          </footer>
        </>
      )}
    </div>
  );
}
