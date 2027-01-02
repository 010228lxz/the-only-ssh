import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowLeft,
  Folder,
  FileText,
  FileDiff,
  Monitor,
  Server,
  RefreshCw,
  Search,
  Trash2,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import {
  allowed,
  apply,
  deleting,
  destination,
  location,
  prepare,
  scan,
  type End,
  type Plan,
  type Row,
  type Pair,
  type Change,
} from "../compare";
import { label, type Item, type Location } from "../paneFiles";
import { errorMessage } from "../errors";
import { fmtSize, fmtTime } from "../util";
import CompareFiles from "./CompareFiles";
import { Sheet } from "./FileSheet";

const choices: Record<Change, string> = {
  right: "Copy →",
  left: "Copy ←",
  deleteLeft: "Delete left",
  deleteRight: "Delete right",
};
const actions = Object.keys(choices) as Change[];
const tint = (s: Row["status"]) =>
  s === "Different" ? "modified" : s === "Right only" ? "added" : s === "Left only" ? "removed" : undefined;

export default function FolderCompare({
  roots,
  close,
  refresh,
}: {
  roots: Pair<Location>;
  close: () => void;
  refresh: () => void;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [selected, select] = useState(new Map<string, Change>());
  const [plan, review] = useState<Plan[]>();
  const [confirmed, confirm] = useState(false);
  const [options, setOptions] = useState(false);
  const [contents, check] = useState(false);
  const [ignore, exclude] = useState("");
  const [links, showLinks] = useState(true);
  const [planned, showPlanned] = useState(false);
  const [only, filter] = useState(true);
  const [query, search] = useState("");
  const [folded, fold] = useState(new Set<string>());
  const [count, limit] = useState(150);
  const [files, compare] = useState<Pair<End>>();
  const [busy, working] = useState("");
  const [progress, report] = useState("");
  const [notice, message] = useState("");
  const task = useRef<AbortController | null>(null);
  const [scanned, done] = useState(false);
  function reset() {
    showPlanned(false);
    select(new Map());
    review(undefined);
    confirm(false);
    setRows([]);
    done(false);
    limit(150);
    fold(new Set());
  }
  async function run(mode: "Scan" | "Review" | "Apply") {
    if (task.current) return;
    const c = new AbortController();
    task.current = c;
    working(mode);
    message("");
    report("");
    try {
      if (mode === "Scan") {
        reset();
        const result = await scan(roots, { contents, ignore, links }, c.signal, report);
        if (!c.signal.aborted) {
          setRows(result);
          done(true);
          message("");
        }
      } else if (mode === "Review") {
        confirm(false);
        const steps = await prepare(roots, rows, selected, c.signal, report);
        if (!c.signal.aborted) review(steps);
      } else if (plan) {
        if (plan.some((p) => deleting(p.action)) && !confirmed) return;
        await apply(roots, rows, plan, c.signal, report);
        message(
          `Applied ${plan.length} ${plan.length === 1 ? "action" : "actions"}. Scan again to compare the updated folders.`,
        );
      }
    } catch (e) {
      if (task.current === c)
        message(
          (c.signal.aborted ? "Stopped" : errorMessage(e)) +
            (mode === "Apply" ? " · Earlier actions may have completed. Scan again." : ""),
        );
    } finally {
      if (mode === "Apply") {
        reset();
        refresh();
      }
      if (task.current === c) {
        task.current = null;
        working("");
        report("");
      }
    }
  }
  useEffect(() => {
    void run("Scan");
    return () => {
      task.current?.abort();
      task.current = null;
    };
  }, []);
  const visible = rows.filter((row) => {
    if (planned && selected.size) return selected.has(row.name);
    if (only && (row.status === "Same" || row.status === "Folder")) return false;
    if (!row.name.toLowerCase().includes(query.toLowerCase())) return false;
    if (!query && !only && folded.size) {
      for (let index = row.name.indexOf("/"); index >= 0; index = row.name.indexOf("/", index + 1))
        if (folded.has(row.name.slice(0, index))) return false;
    }
    return true;
  });
  const hiddenSelections = selected.size - visible.slice(0, count).filter(row => selected.has(row.name)).length;
  const deleteSelections = [...selected.values()].filter(deleting).length;
  const deletes = plan?.filter((s) => deleting(s.action)).length ?? 0;
  const bytes =
    plan?.reduce((sum, { row, action }) => {
      const f = row.items[1 - destination(action)];
      return sum + (!deleting(action) && f && !f.is_dir ? f.size : 0);
    }, 0) ?? 0;
  function choose(items: Row[], action?: Change) {
    const next = new Map(selected);
    for (const row of items) {
      if (!action) next.delete(row.name);
      else if (allowed(row, action)) next.set(row.name, action);
    }
    if (!next.size) showPlanned(false);
    select(next);
  }
  if (files)
    return (
      <CompareFiles
        files={files}
        close={() => compare(undefined)}
        refresh={() => {
          reset();
          refresh();
          message("File saved. Scan again to refresh the comparison.");
        }}
      />
    );
  function pathCell(row: Row, item?: Item) {
    if (!item) return <td className="cmp-missing" aria-label="Missing" />;
    const tree = item.is_dir && !item.is_symlink && !only && !query && row.status !== "Type mismatch";
    const date = fmtTime(item.mtime);
    const size = item.is_symlink ? "Link" : item.is_dir ? "" : item.size ? fmtSize(item.size) : "0 B";
    return (
      <td title={[row.name, size, date].filter(Boolean).join(" · ")}>
        <div
          className="cmp-path"
          style={{ paddingLeft: only || query ? 0 : Math.min(50, (row.name.split("/").length - 1) * 12) }}
        >
          {tree && (
            <button
              disabled={!!busy}
              aria-label={"Toggle " + row.name}
              aria-expanded={!folded.has(row.name)}
              onClick={() => {
                const next = new Set(folded);
                if (next.has(row.name)) next.delete(row.name);
                else next.add(row.name);
                fold(next);
              }}
            >
              {folded.has(row.name) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            </button>
          )}
          {item.is_dir ? <Folder size={15} /> : <FileText size={15} />}
          <span className="spacer">{row.name}</span>
          <small>{size}</small>
          <small className="cmp-date">{date}</small>
        </div>
      </td>
    );
  }
  const toolbar = plan ? (
    <span className="spacer" />
  ) : (
    <>
      <label className="cmp-search">
        <Search size={15} />
        <input
          type="search"
          placeholder="Filter paths"
          aria-label="Filter paths"
          value={planned ? "" : query} disabled={planned}
          onChange={(e) => {
            search(e.target.value);
            limit(150);
          }}
        />
      </label>
      <label>
        <input type="checkbox" checked={only} disabled={planned} onChange={() => filter(!only)} />
        Only differences
      </label>
      <span className="spacer" />
      <button
        title="Copy filtered to left" aria-label="Copy filtered to left"
        disabled={!!busy || !visible.some((row) => allowed(row, "left"))}
        onClick={() => choose(visible, "left")}
      >
        <ArrowLeft size={15} />
        <span>Copy filtered</span>
      </button>
      <button
        title="Copy filtered to right" aria-label="Copy filtered to right"
        disabled={!!busy || !visible.some((row) => allowed(row, "right"))}
        onClick={() => choose(visible, "right")}
      >
        <span>Copy filtered</span>
        <ArrowRight size={15} />
      </button>
    </>
  );
  return (
    <Sheet
      title={plan ? "Review synchronization" : "Compare folders"}
      close={close}
      busy={busy === "Apply"}
      comparison={toolbar}
    >
      <div className="cmp-roots">
        {roots.map((root, i) => (
          <div key={i} title={location(root)}>
            {root.source === null ? <Monitor size={17} /> : <Server size={17} />}
            <div className="spacer">
              <strong>{label(root.source)}</strong>
              <small>{root.path}</small>
            </div>
            <small>{i ? "Right" : "Left"}</small>
          </div>
        ))}
      </div>
      {notice && (
        <p className="cmp-note" role="status">
          {notice}
        </p>
      )}
      {busy && (
        <div className="fs-bar cmp-note">
          <strong>{busy}</strong>
          <small className="spacer">{progress}</small>
          <button onClick={() => task.current?.abort()}>
            {busy === "Apply" ? "Stop after current action" : "Cancel"}
          </button>
        </div>
      )}
      {!plan ? (
        <>
          <fieldset disabled={!!busy} className="fs-bar cmp-strip">
            <button aria-expanded={options} onClick={() => setOptions(!options)}>
              {options ? <ChevronDown size={15} /> : <ChevronRight size={15} />} Scan options
            </button>
            <small className="spacer">
              {contents ? "Compare contents" : "Size and modified date"}
              {ignore.trim() && " · Exclusions on"}{!links && " · Skipped links hidden"}
            </small>
            <button className="cmp-scan" onClick={() => run("Scan")}>
              <RefreshCw size={14} />
              Scan folders
            </button>
            {options && <div className="fs-bar scan-options">
              <input
                className="spacer"
                placeholder="Ignore globs, e.g. .git, *.tmp"
                aria-label="Ignore patterns"
                value={ignore}
                onChange={(e) => {
                  exclude(e.target.value);
                  reset();
                }}
              />
              <label>
                <input
                  type="checkbox"
                  checked={contents}
                  onChange={(e) => {
                    check(e.target.checked);
                    reset();
                  }}
                />
                Compare contents
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={links}
                  onChange={(e) => {
                    showLinks(e.target.checked);
                    reset();
                  }}
                />
                Show skipped links
              </label>
            </div>}
          </fieldset>
          {scanned && (
            <>
              <div className="fs-scroll cmp-results">
                <table>
                  <thead>
                    <tr>
                      <th>Left path</th>
                      <th>Comparison</th>
                      <th>Action</th>
                      <th>Right path</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.slice(0, count).map((row) => {
                      const [l, r] = row.items;
                      const folder = l?.is_dir || r?.is_dir;
                      const canDiff = l && r && !l.is_dir && !r.is_dir && !l.is_symlink && !r.is_symlink;
                      const opts = actions.filter((a) => allowed(row, a));
                      const open = () => {
                        if (canDiff && !busy)
                          compare([
                            { source: roots[0].source, item: l },
                            { source: roots[1].source, item: r },
                          ]);
                      };
                      const choice = selected.get(row.name);
                      return (
                        <tr
                          key={row.name}
                          data-selected={!!choice}
                          data-diff={tint(row.status)}
                          onDoubleClick={(e) => {
                            if (!(e.target as HTMLElement).closest("button, select")) open();
                          }}
                        >
                          {pathCell(row, l)}
                          <td className="cmp-status">
                            {canDiff ? (
                              <button
                                disabled={!!busy}
                                title={"Compare files · " + row.name}
                                aria-label={"Compare files · " + row.name}
                                onClick={open}
                              >
                                <FileDiff size={14} />
                                {row.status}
                              </button>
                            ) : (
                              row.status
                            )}
                          </td>
                          <td>
                            {!!opts.length && (
                              <select
                                className={choice && deleting(choice) ? "danger" : ""}
                                aria-label={"Action for " + row.name}
                                disabled={!!busy}
                                value={selected.get(row.name) ?? ""}
                                onChange={(e) =>
                                  choose(
                                    folder
                                      ? rows.filter((f) => f === row || f.name.startsWith(row.name + "/"))
                                      : [row],
                                    e.target.value as Change,
                                  )
                                }
                              >
                                <option value="">Skip</option>
                                {opts.map((a) => (
                                  <option key={a} value={a}>
                                    {choices[a]}
                                  </option>
                                ))}
                              </select>
                            )}
                          </td>
                          {pathCell(row, r)}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!visible.length && (
                  <p className="cmp-empty">{only && !query ? "No differences found" : "No matching paths"}</p>
                )}
                {visible.length > count && <button onClick={() => limit(count + 150)}>Show more</button>}
              </div>
              <footer className="cmp-bottom">
                <div className="spacer">
                  <strong>{selected.size} selected across all filters</strong>
                  {!!hiddenSelections && <strong> · {hiddenSelections} hidden</strong>}
                  {!!deleteSelections && <strong style={{ color: "var(--red)" }}> · {deleteSelections} marked for deletion</strong>}
                  {" · "}{visible.length} of{" "}
                  {rows.length} paths
                  <small>
                    Folder actions include scanned children. Links are skipped.{" "}
                    {contents
                      ? "Equal-size files checked by SHA-256."
                      : "Size and time alone can miss changes."}
                  </small>
                </div>
                {!!selected.size && (planned || !!hiddenSelections) &&
                  <button disabled={!!busy} onClick={() => showPlanned(!planned)}>
                    {planned ? "Back to filter" : "Show planned"}
                  </button>}
                <button disabled={!!busy || !selected.size} onClick={() => { showPlanned(false); select(new Map()); }}>
                  Clear selection
                </button>
                <button className="primary" disabled={!!busy || !selected.size} onClick={() => run("Review")}>
                  Review sync
                </button>
              </footer>
            </>
          )}
          {!scanned && !busy && !notice && (
            <p className="cmp-empty">Scan folders to update the comparison.</p>
          )}
        </>
      ) : (
        <>
          <p className="cmp-strip">
            <strong>Dry run</strong> · {plan.length} {plan.length === 1 ? "action" : "actions"} ·{" "}
            {bytes ? fmtSize(bytes) : "0 B"} to copy · {deletes} {deletes === 1 ? "deletion" : "deletions"}
          </p>
          <div className="fs-scroll cmp-plan">
            <table>
              <thead>
                <tr>
                  <th>Relative path</th>
                  <th>Action</th>
                  <th>Destination</th>
                  <th>Size</th>
                </tr>
              </thead>
              <tbody>
                {plan.map(({ row, action }) => {
                  const dest = destination(action);
                  return (
                    <tr key={row.name}>
                      <td>
                        {row.items.some((f) => f?.is_dir) ? <Folder size={15} /> : <FileText size={15} />}{" "}
                        {row.name}
                      </td>
                      <td className={deleting(action) ? "danger" : ""}>
                        {deleting(action) ? (
                          <Trash2 size={14} />
                        ) : dest ? (
                          <ArrowRight size={14} />
                        ) : (
                          <ArrowLeft size={14} />
                        )}{" "}
                        {deleting(action)
                          ? choices[action]
                          : row.items[dest]
                            ? "Overwrite"
                            : row.items[1 - dest]?.is_dir
                              ? "Create folder"
                              : "Copy file"}
                      </td>
                      <td>
                        {dest ? "Right" : "Left"} · {label(roots[dest].source)}
                      </td>
                      <td>{fmtSize(row.items[deleting(action) ? dest : 1 - dest]?.size ?? 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <footer className="sync-actions">
            {!!deletes && (
              <label className="danger cmp-strip">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={!!busy}
                  onChange={() => confirm(!confirmed)}
                />
                Permanently delete {deletes} selected {deletes === 1 ? "item" : "items"}. Only empty folders can
                be deleted.
              </label>
            )}
            <div className="cmp-bottom">
              <button disabled={!!busy} onClick={() => review(undefined)}>
                Back
              </button>
              <small className="spacer">
                Changes take effect in order. Completed actions cannot be undone.
              </small>
              <button
                className="primary"
                disabled={!!busy || (!!deletes && !confirmed)}
                onClick={() => run("Apply")}
              >
                Apply plan
              </button>
            </div>
          </footer>
        </>
      )}
    </Sheet>
  );
}
