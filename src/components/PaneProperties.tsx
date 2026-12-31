import { useState } from "react";
import type { End } from "../compare";
import { label, provider } from "../paneFiles";
import { errorMessage } from "../errors";
import { fmtPerm } from "../util";
import { validName } from "../fileTools";
import { Sheet } from "./FileSheet";

export default function PaneProperties({
  file,
  close,
  refresh,
}: {
  file: End;
  close: () => void;
  refresh: () => void;
}) {
  const { item, source } = file;
  const [name, setName] = useState(item.name);
  const original = item.perm == null ? "" : (item.perm & 0o7777).toString(8).padStart(3, "0");
  const [mode, setMode] = useState(original);
  const [busy, setBusy] = useState(false);
  const [error, message] = useState("");
  const valid = /^[0-7]{3,4}$/.test(mode);
  async function save(op: "rename" | "chmod") {
    const fs = provider(source);
    setBusy(true);
    try {
      const current = await fs.stat(item.path);
      if (
        !current ||
        current.is_symlink ||
        current.is_dir !== item.is_dir ||
        current.mtime !== item.mtime ||
        current.size !== item.size
      )
        throw new Error("This item changed. Refresh the pane before editing.");
      if (op === "rename") await fs.rename(item, name);
      else await fs.chmod(item, parseInt(mode, 8));
      refresh();
      close();
    } catch (e) {
      message(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet title="Item properties" busy={busy} close={close}>
      <small>
        {label(source)} · {item.path}
      </small>
      <div className="fs-bar">
        <input className="spacer" aria-label="Item name" value={name} onChange={(e) => setName(e.target.value)} />
        <button disabled={busy || name === item.name || !validName(name)} onClick={() => save("rename")}>
          Rename
        </button>
      </div>
      {original && (
        <div className="fs-bar">
          <label>
            Permissions
            <input
              aria-label="Octal permissions"
              value={mode}
              maxLength={4}
              onChange={(e) => setMode(e.target.value)}
            />
          </label>
          <code className="spacer">
            {valid ? fmtPerm(parseInt(mode, 8), item.is_dir) : "Use three or four octal digits"}
          </code>
          <button disabled={busy || !valid || mode === original} onClick={() => save("chmod")}>
            Apply permissions
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </Sheet>
  );
}
