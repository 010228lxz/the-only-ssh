import { useEffect, useRef, useState } from "react";
import { Folder, FileText } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { finish, localFiles, validName, type Stage } from "../fileTools";
import { provider, label, type Location, type Item } from "../paneFiles";
import { sftpDownload, sftpUpload } from "../api";
import { fmtSize } from "../util";
import { errorMessage } from "../errors";
import { Sheet } from "./FileSheet";

const extension = /\.(?:zip|tar(?:\.(?:gz|bz2|xz))?|tgz|gz)$/i;
export const archiveFile = (f: Item) => !f.is_dir && !f.is_symlink && extension.test(f.name);
export type Archive = { file: Item; folder: Location };
type Member = { name: string; dir: boolean; size: number };

export function ArchiveBrowser({
  archive,
  close,
  refresh,
}: {
  archive: Archive;
  close: () => void;
  refresh: () => void;
}) {
  const { file, folder } = archive;
  const { source } = folder;
  const [stage, set] = useState<Stage>();
  const [items, list] = useState<Member[]>([]);
  const [prefix, enter] = useState("");
  const [selection, choose] = useState<string[]>([]);
  const [busy, working] = useState("Opening…");
  const [error, message] = useState("");
  const [preview, show] = useState<{ name: string; text: string }>();
  const [exporting, extract] = useState<string[]>();
  const [parent, setParent] = useState(folder.path);
  const [name, rename] = useState(file.name.replace(extension, "") + " extracted");
  const pending = useRef(0);
  useEffect(() => {
    let id: string | undefined,
      disposed = false;
    async function load() {
      if (disposed) return;
      if (file.size > 512 * 1024 * 1024) throw new Error("Choose an archive up to 512 MiB");
      const data = await localFiles<Stage>({ kind: "prepare", names: [file.name] });
      id = data.id;
      if (disposed) {
        await localFiles({ kind: "release", id });
        return;
      }
      if (source !== null) {
        working("Downloading to a private temporary folder…");
        await finish(sftpDownload(source, file.path, data.paths[0], "strict"));
      }
      if (disposed) return;
      working("Checking and unpacking archive…");
      const entries = await localFiles<Member[]>({
        kind: "archive",
        id,
        action: { op: "browse", local: source === null ? file.path : undefined },
      });
      if (!disposed) {
        list(entries);
        set(data);
      }
    }
    void Promise.resolve()
      .then(load)
      .catch((e) => {
        if (!disposed) message(errorMessage(e));
      })
      .finally(() => {
        if (!disposed) working("");
      });
    return () => {
      disposed = true;
      if (id) void localFiles({ kind: "release", id });
    };
  }, []);
  const children = items
    .filter((i) => i.name.startsWith(prefix) && !i.name.slice(prefix.length).includes("/"))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  const crumbs = prefix.split("/").filter(Boolean);
  function navigate(path: string) {
    pending.current++;
    enter(path);
    show(undefined);
    message("");
  }
  async function view(item: Member) {
    if (!stage) return;
    if (item.dir) return navigate(item.name + "/");
    const seq = ++pending.current;
    message("");
    show(undefined);
    try {
      const result = await localFiles<{ text: string; truncated: boolean }>({
        kind: "archive",
        id: stage.id,
        action: { op: "preview", entry: item.name },
      });
      if (seq === pending.current)
        show({ name: item.name, text: result.text + (result.truncated ? "\n… Preview limited to 64 KiB" : "") });
    } catch (e) {
      if (seq === pending.current) message(errorMessage(e));
    }
  }
  async function save() {
    if (!stage || !exporting || busy) return;
    message("");
    working("Extracting…");
    try {
      if (!validName(name) || !parent) throw new Error("Choose a destination and a new folder name");
      const fs = provider(source);
      const dir = await fs.list(parent);
      const target = await fs.target(dir.path, name);
      if (target.exists) throw new Error("Choose a new folder name. The destination already exists.");
      const path = await localFiles<string>({
        kind: "archive",
        id: stage.id,
        action: { op: "export", entries: exporting, local: source === null ? target.path : undefined },
      });
      if (source !== null) await finish(sftpUpload(source, path, target.path, "strict"));
      refresh();
      extract(undefined);
      choose([]);
      message("Extracted to " + target.path);
    } catch (e) {
      message(errorMessage(e));
    } finally {
      working("");
    }
  }
  return (
    <Sheet title="Browse archive" busy={!!exporting && !!busy} close={close}>
      <strong>
        {label(source)} · {file.name}
      </strong>
      {busy && <p role="status">{busy}</p>}
      {error && <p role="status">{error}</p>}
      {stage &&
        (exporting ? (
          <>
            <p>
              Extract {exporting.length} {exporting.length === 1 ? "entry" : "entries"} and associated files into a
              new folder on {label(source)}. Existing files will be kept.
            </p>
            <div className="fs-bar">
              <input
                className="spacer"
                aria-label="Destination folder"
                value={parent}
                onChange={(e) => setParent(e.target.value)}
              />
              {source === null && (
                <button
                  onClick={async () => {
                    const dir = await open({ directory: true });
                    if (typeof dir === "string") setParent(dir);
                  }}
                >
                  Choose folder…
                </button>
              )}
            </div>
            <input aria-label="New folder name" value={name} onChange={(e) => rename(e.target.value)} />
            <div className="fs-bar">
              <button
                disabled={!!busy}
                onClick={() => {
                  extract(undefined);
                  message("");
                }}
              >
                Back
              </button>
              <button className="primary" disabled={!!busy || !name} onClick={save}>
                Extract
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="fs-bar archive-path" role="navigation" aria-label="Archive path">
              <button onClick={() => navigate("")}>Archive</button>
              {crumbs.map((part, i) => (
                <button key={i} onClick={() => navigate(crumbs.slice(0, i + 1).join("/") + "/")}>
                  / {part}
                </button>
              ))}
            </div>
            <div className="fs-pair fs-members">
              <div className="fs-scroll">
                {children.map((f) => (
                  <div className="fs-bar" key={f.name}>
                    <input
                      type="checkbox"
                      aria-label={"Select " + f.name}
                      checked={selection.includes(f.name)}
                      onChange={(e) =>
                        choose(e.target.checked ? [...selection, f.name] : selection.filter((n) => n !== f.name))
                      }
                    />
                    <button className="spacer" onClick={() => view(f)}>
                      {f.dir ? <Folder size={15} /> : <FileText size={15} />}
                      {f.name.slice(prefix.length)}
                    </button>
                    <small>{!f.dir && fmtSize(f.size)}</small>
                  </div>
                ))}
                {!children.length && <p>Empty folder</p>}
              </div>
              <div className="fs-scroll">
                {preview ? (
                  <>
                    <strong>{preview.name}</strong>
                    <pre>{preview.text}</pre>
                  </>
                ) : (
                  <small>Select a file name to preview its contents.</small>
                )}
              </div>
            </div>
            <div className="fs-bar">
              <small className="spacer">
                {items.length} {items.length === 1 ? "entry" : "entries"} · {selection.length} selected
              </small>
              <button
                disabled={!items.length}
                onClick={() => {
                  message("");
                  extract(items.map((i) => i.name));
                }}
              >
                Extract all…
              </button>
              <button
                className="primary"
                disabled={!selection.length}
                onClick={() => {
                  message("");
                  extract(selection);
                }}
              >
                {selection.length ? `Extract ${selection.length} ${selection.length === 1 ? "item" : "items"}…` : "Extract selected…"}
              </button>
            </div>
          </>
        ))}
    </Sheet>
  );
}
