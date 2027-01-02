import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FoldVertical,
  Monitor,
  Pencil,
  Save,
  Server,
  Undo2,
  Columns2,
} from "lucide-react";
import { fingerprint, type End, type Pair, type Side } from "../compare";
import { provider, label } from "../paneFiles";
import { errorMessage } from "../errors";
import { fmtSize } from "../util";
import DiffPanes from "./DiffPanes";
import SourceView from "./SourceView";
import type { Block } from "../textDiff";
import { useDiff } from "./TextDiff";
import { Sheet } from "./FileSheet";

type Doc = { saved: string; text: string; revision: string };
export default function CompareFiles({
  files,
  close,
  refresh,
}: {
  files: Pair<End>;
  close: () => void;
  refresh: () => void;
}) {
  const [docs, set] = useState<Pair<Doc>>();
  const [notice, message] = useState("");
  const [saving, saveSide] = useState<Side>();
  const [editing, edit] = useState(false);
  const [discard, confirm] = useState(false);
  const [ignore, toggle] = useState(false);
  const [cursor, select] = useState({ index: 0 });
  const jump = (index: number) => select({ index });
  const [collapse, fold] = useState(false);
  const expand = useCallback(() => fold(false), []);
  const [undo, remember] = useState<{ side: Side; text: string; index: number }>();
  const dirty = docs?.some((d) => d.text !== d.saved);
  const blocks = useDiff(docs?.[0].text ?? "", docs?.[1].text ?? "", ignore);
  const changes = blocks?.filter((b) => b.changed) ?? [];
  const total = changes.length;
  const current = Math.min(cursor.index, Math.max(0, total - 1));
  function navigate(step: number) {
    if (total && !editing) jump((current + total + step) % total);
  }
  function merge(b: Block, side: Side, index: number) {
    if (!docs || saving !== undefined) return;
    const text = docs[side].text;
    const offset = side ? b.b : b.a;
    const [from, to] = side ? [b.left, b.right] : [b.right, b.left];
    change(side, text.slice(0, offset) + from + text.slice(offset + to.length));
    remember({ side, text, index });
    jump(index);
  }
  useEffect(() => {
    const c = new AbortController();
    async function load() {
      const read = await Promise.all(
        files.map(async ({ item, source }) => {
          if (item.size > 1048576) return;
          try {
            const data = await provider(source).read(item.path);
            if (!data.revision || data.content === undefined || data.truncated || data.image || data.binary)
              return;
            return { text: data.content, saved: data.content, revision: data.revision };
          } catch (e) {
            if (!errorMessage(e).startsWith("Binary or non-UTF-8")) throw e;
          }
        }),
      );
      if (c.signal.aborted) return;
      if (read[0] && read[1]) set([read[0], read[1]]);
      else {
        message("Binary or large file · comparing SHA-256 chunks…");
        const [a, b] = await Promise.all(files.map((f) => fingerprint(f, c.signal)));
        if (!c.signal.aborted)
          message(
            "Binary or large file · " +
              (files[0].item.size === files[1].item.size && a === b
                ? "Identical contents"
                : "Different contents") +
              " · SHA-256 checked",
          );
      }
    }
    void load().catch((e) => {
      if (!c.signal.aborted) message(errorMessage(e));
    });
    return () => c.abort();
  }, []);
  function change(i: Side, text: string) {
    if (!docs || saving !== undefined) return;
    const copy: Pair<Doc> = [...docs];
    copy[i] = { ...copy[i], text };
    set(copy);
    remember(undefined);
    confirm(false);
    message("");
  }
  async function save(i: Side) {
    if (!docs || saving !== undefined) return;
    saveSide(i);
    message("");
    const file = files[i],
      d = docs[i];
    try {
      const result = await provider(file.source).write(file.item.path, d.text, d.revision);
      if (!result.revision) throw new Error("No revision returned. Refresh before editing.");
      const copy: Pair<Doc> = [...docs];
      copy[i] = { ...d, saved: d.text, revision: result.revision };
      set(copy);
      if (undo?.side === i) remember(undefined);
      refresh();
      message(result.warning || "Saved " + file.item.name);
    } catch (e) {
      message(errorMessage(e));
    } finally {
      saveSide(undefined);
    }
  }
  const extensions = files.map((f) => f.item.name.split(".").pop()!.toLowerCase()) as Pair<string>;
  const toolbar = docs ? (
    <>
      <div className="cmp-nav">
        <button
          title="Previous change"
          aria-keyshortcuts="Shift+F7"
          disabled={!total || editing}
          onClick={() => navigate(-1)}
        >
          <ChevronUp size={17} />
        </button>
        <button
          title="Next change"
          aria-keyshortcuts="F7"
          disabled={!total || editing}
          onClick={() => navigate(1)}
        >
          <ChevronDown size={17} />
        </button>
        <span aria-live="polite">
          {blocks ? (total ? `Change ${current + 1} of ${total}` : "No changes") : "Comparing…"}
        </span>
      </div>
      <span className="spacer" />
      <div className="cmp-display" role="group" aria-label="View options">
        <label>
          <input
            type="checkbox"
            checked={ignore}
            onChange={(e) => {
              toggle(e.target.checked);
              jump(0);
            }}
          />
          Ignore whitespace
        </label>
        <button
          aria-pressed={collapse}
          title="Collapse unchanged lines"
          disabled={editing || !total}
          onClick={() => fold(!collapse)}
        >
          <FoldVertical size={16} />
        </button>
      </div>
      <button
        title="Undo last merge"
        disabled={!undo || saving !== undefined}
        onClick={() => {
          if (undo) {
            change(undo.side, undo.text);
            jump(undo.index);
          }
        }}
      >
        <Undo2 size={16} />
      </button>
      <button
        aria-pressed={editing}
        title={editing ? "Show changes" : "Edit both sides"}
        onClick={() => edit(!editing)}
      >
        {editing ? <Columns2 size={15} /> : <Pencil size={15} />}
        <span>{editing ? "Show changes" : "Edit both sides"}</span>
      </button>
    </>
  ) : (
    <span className="spacer" />
  );
  return (
    <Sheet
      title="Compare files"
      close={() => (dirty ? confirm(true) : close())}
      busy={saving !== undefined}
      comparison={toolbar}
      onKeyDown={(e) => {
        if (e.key === "F7" && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          navigate(e.shiftKey ? -1 : 1);
        }
      }}
    >
      {discard && (
        <div className="cmp-note fs-bar" role="alert">
          <strong className="spacer">Discard unsaved edits?</strong>
          <button onClick={() => confirm(false)}>Keep editing</button>
          <button className="danger" onClick={close}>
            Discard edits
          </button>
        </div>
      )}
      <div className="cmp-roots">
        {([0, 1] as const).map((i) => {
          const { source, item } = files[i];
          const modified = docs && docs[i].saved !== docs[i].text;
          return (
            <div key={i}>
              {source === null ? <Monitor size={17} /> : <Server size={17} />}
              <div className="spacer">
                <strong title={item.name}>
                  {item.name}
                  {modified && <i aria-label="Unsaved changes" />}
                </strong>
                <small title={item.path}>
                  {label(source)} · {item.path}
                </small>
              </div>
              <small className="cmp-size">{item.size ? fmtSize(item.size) : "0 B"}</small>
              {docs && (
                <button
                  className={modified ? "primary" : ""}
                  disabled={saving !== undefined || !modified}
                  aria-label={i ? "Save right" : "Save left"}
                  title={`Save to ${label(source)} · ${item.path}`}
                  onClick={() => save(i)}
                >
                  <Save size={14} />
                  <span>Save</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
      {notice && (
        <p className="cmp-note" role="status">
          {notice}
        </p>
      )}
      {!docs && !notice && <p className="cmp-note">Reading files…</p>}
      {docs &&
        (editing ? (
          <div className="cmp-writing">
            {([0, 1] as const).map((i) => (
              <SourceView
                initialOffset={i ? changes[current]?.b : changes[current]?.a}
                key={i}
                label={i ? "Right file" : "Left file"}
                autoFocus={!i}
                disabled={saving !== undefined}
                tail={false}
                extension={extensions[i]}
                text={docs[i].text}
                change={(value) => {
                  const crlf = docs[i].text.includes("\r\n") && !/(^|[^\r])\n/.test(docs[i].text);
                  change(i, crlf ? value.replace(/\n/g, "\r\n") : value);
                }}
              />
            ))}
          </div>
        ) : (
          blocks && (
            <DiffPanes
              blocks={blocks}
              cursor={cursor}
              current={current}
              jump={jump}
              merge={merge}
              collapse={collapse}
              expand={expand}
              saving={saving !== undefined}
              languages={
                docs[0].text.length + docs[1].text.length > 65536 || blocks.length > 300
                  ? ["", ""]
                  : extensions
              }
            />
          )
        ))}
      {docs && (
        <footer className="cmp-bottom">
          {!editing && (
            <>
              <span data-diff="modified">Modified</span>
              <span data-diff="added">Added</span>
              <span data-diff="removed">Removed</span>
            </>
          )}
          <span className="spacer" />
          {dirty ? (
            <strong>Unsaved changes</strong>
          ) : editing ? (
            "Editing both files"
          ) : (
            <span>Previous / next change　⇧ F7 / F7</span>
          )}
        </footer>
      )}
    </Sheet>
  );
}
