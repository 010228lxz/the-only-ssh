import PaneProperties from "./PaneProperties";
import { ArchiveBrowser, archiveFile, type Archive } from "./ArchiveBrowser";
import CompareFiles from "./CompareFiles";
import FolderCompare from "./FolderCompare";
import type { End, Pair } from "../compare";
import type { Location } from "../paneFiles";
import { useEffect, useId, useRef, useState } from "react";
import {
  ChevronDown,
  ArrowLeft,
  ArrowRight,
  Columns2,
  Info,
  GitCompare,
  FileDiff,
  FileArchive,
  File,
  Folder,
  Link2,
  PanelBottom,
  SquareArrowOutUpRight,
  X,
} from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useFileLibrary } from "../fileTools";
import { useStore } from "../store";
import { fmtSize, fmtTime } from "../util";
import { errorMessage } from "../errors";
import { label, transferItems, type Item } from "../paneFiles";
import { startUploads } from "./fileUploads";
import { AppButton } from "./AppButton";
import type { Ask } from "./ConflictDialog";
import { PaneToolbar } from "./PaneToolbar";
import { useFilePane, type Pane } from "./useFilePane";
import { GlassPopover, GlassPopoverContent, GlassPopoverTitle, GlassPopoverTrigger } from "./liquid-glass/glass-popover";
import { useDesktopMenu } from "./useDesktopMenu";
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from "./liquid-glass/glass-button-group";
import {
  GlassDropdownMenu, GlassDropdownMenuContent, GlassDropdownMenuItem, GlassDropdownMenuTrigger,
} from "./liquid-glass/glass-dropdown-menu";
import "./dualPane.css";

type Props = { sid: string; ask: Ask; visible: boolean; full: boolean; close: () => void };
type Drag = {
  side: number;
  x: number;
  y: number;
  items: Item[];
  path: string;
  destination: string;
  active: boolean;
};

function PaneList({
  pane,
  begin,
  archive,
}: {
  archive: (item: Item) => void;
  pane: Pane;
  begin: (e: React.PointerEvent, f: Item) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [pane.path]);
  const selected = new Set(pane.selection);
  return (
    <div
      ref={list}
      className="pane-list"
      aria-label="Files. Tab switches panes. F5 copies, F6 moves."
      role="group"
      tabIndex={0}
      onKeyDown={(e) => {
        const item = pane.chosen[pane.chosen.length - 1];
        if (!pane.ready) return;
        if (e.key === "Enter" && item?.is_dir && !item.is_symlink) void pane.load(item.path);
        else if (e.key === "Enter" && item && archiveFile(item)) archive(item);
        else if (e.key === "Backspace" && pane.listing?.parent) void pane.load(pane.listing.parent);
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a")
          pane.select(pane.rows.map((f) => f.path));
        else if (e.key === "Escape") pane.select([]);
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          const i = Math.max(
            0,
            Math.min(pane.rows.length - 1, pane.rows.indexOf(item) + (e.key === "ArrowDown" ? 1 : -1)),
          );
          if (pane.rows[i]) {
            pane.select([pane.rows[i].path]);
            list.current?.querySelectorAll("tbody tr")[i]?.scrollIntoView({ block: "nearest" });
          }
        } else return;
        e.preventDefault();
      }}
    >
      {!pane.connected ? (
        <p role="alert">Disconnected. Choose another source.</p>
      ) : pane.error ? (
        <p role="alert">{pane.error}</p>
      ) : pane.loading ? (
        <p>Loading…</p>
      ) : !pane.rows.length ? (
        <p>Empty folder</p>
      ) : (
        <table className="files-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Size</th>
              <th>Modified</th>
            </tr>
          </thead>
          <tbody>
            {pane.rows.map((f) => (
              <tr
                key={f.path}
                aria-selected={selected.has(f.path)}
                className={selected.has(f.path) ? "selected" : ""}
                title={f.is_symlink ? "Symbolic link" : f.name}
                onPointerDown={(e) => {
                  list.current?.focus({ preventScroll: true });
                  begin(e, f);
                }}
                onClick={(e) => pane.choose(f, e)}
                onDoubleClick={() => {
                  if (f.is_dir && !f.is_symlink) void pane.load(f.path);
                  else if (archiveFile(f)) archive(f);
                }}
              >
                <td>
                  <div>
                    {f.is_symlink ? <Link2 size={15} /> : f.is_dir ? <Folder size={16} /> : <File size={16} />}
                    <span>{f.name}</span>
                  </div>
                </td>
                <td>{f.is_dir ? "—" : fmtSize(f.size)}</td>
                <td>{fmtTime(f.mtime)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function DualPane({ sid, ask, visible, full, close }: Props) {
  const left = useFilePane(null, visible);
  const right = useFilePane(sid, visible);
  const panes = [left, right];
  const root = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState(0);
  const [phase, setPhase] = useState("");
  const [drop, setDrop] = useState<number>();
  const drag = useRef<Drag | null>(null);
  const running = useRef<AbortController | null>(null);
  const active = panes[side];
  const target = panes[1 - side];
  const targetId = useId();
  const { menuProps } = useDesktopMenu<"compare" | "route" | null>(null);
  const destination = `${side ? "Left" : "Right"} · ${label(target.source)} · ${target.path}`;
  const [folders, compareFolders] = useState<Pair<Location>>();
  const [files, compareFiles] = useState<Pair<End>>();
  const [properties, info] = useState<End>();
  const [archive, browse] = useState<Archive>();
  const locationOf = (p: Pane) => ({ source: p.source, path: p.path });
  const pair = panes.every((p) => p.chosen.length === 1 && !p.chosen[0].is_dir && !p.chosen[0].is_symlink);
  const openFolders = () => compareFolders([locationOf(left), locationOf(right)]);
  const openFiles = () => {
    if (pair && left.ready && right.ready && !phase) compareFiles([
      { source: left.source, item: left.chosen[0] },
      { source: right.source, item: right.chosen[0] },
    ]);
  };
  const comparingFiles = pair && left.ready && right.ready;
  const selected = active.chosen.length;
  function refresh() {
    for (const pane of latest.current) {
      if (pane.connected) void pane.refresh();
      const state = useStore.getState();
      if (pane.source && state.files[pane.source]?.path === pane.path)
        void state.listFiles(pane.source, pane.path, "refresh");
    }
  }
  useEffect(() => {
    if (!visible) return;
    const fileCommand = (e: Event) => {
      if ((e as CustomEvent).detail === "hidden") {
        active.select([]);
        active.showHidden(!active.hidden);
      } else if (!running.current) {
        close();
        requestAnimationFrame(() =>
          document.querySelector<HTMLButtonElement>(".files-card:not([hidden]) [title='File actions']")?.click(),
        );
      }
    };
    window.addEventListener("file-command", fileCommand);
    return () => window.removeEventListener("file-command", fileCommand);
  }, [visible, active.hidden, side, close]);
  const Direction = side ? ArrowLeft : ArrowRight;
  const { showToast, setFilesMode } = useStore.getState();
  const enabled = left.ready && right.ready && !(left.source === null && right.source === null) && !phase;
  const latest = useRef(panes);
  latest.current = panes;
  const focus = (i: number) => root.current?.querySelectorAll<HTMLElement>(".pane-list")[i]?.focus();
  useEffect(() => {
    if (visible) focus(side);
  }, [visible]);

  useEffect(() => () => running.current?.abort(), []);
  // The folder tree follows the selected remote, even when it is not the host
  // that owns this tab. A local selection leaves the other server accessible.
  const treeSide = active.source && active.connected ? side : 1 - side;
  const tree = panes[treeSide];
  useEffect(() => {
    if (!visible || !full || !tree.source || !tree.connected) return;
    useFileLibrary.setState({
      tree: {
        owner: sid,
        sid: tree.source,
        path: tree.path,
        hidden: tree.hidden,
        go: (path) => {
          focus(treeSide);
          void tree.load(path);
        },
      },
    });
    return () => {
      useFileLibrary.setState({ tree: undefined });
    };
  }, [sid, visible, full, treeSide, tree.source, tree.connected, tree.path, tree.hidden, tree.load]);

  // Native file drops report physical pixels. Internal drags use pointer capture
  // because the native webview intercepts the HTML drag-and-drop API.
  function hit(x: number, y: number) {
    const node = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-file-pane]");
    if (node && root.current?.contains(node)) return Number(node.dataset.filePane);
  }
  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    const un = getCurrentWebview().onDragDropEvent(({ payload: event }) => {
      if (disposed) return;
      setDrop(undefined);
      if (event.type === "leave" || running.current || document.querySelector(".modal-mask")) return;
      const { x, y } = event.position.toLogical(window.devicePixelRatio);
      const index = hit(x, y);
      if (index === undefined) return;
      const pane = latest.current[index];
      if (!pane.ready || !pane.source) return;
      if (event.type === "drop") void startUploads(pane.source, pane.path, event.paths, ask);
      else setDrop(index);
    });
    const refreshUploaded = (event: Event) => {
      const { sid, folders } = (event as CustomEvent<{ sid: string; folders: Set<string> }>).detail;
      for (const pane of latest.current) {
        if (pane.source === sid && pane.ready && folders.has(pane.path) && !running.current) void pane.refresh();
      }
    };
    window.addEventListener("sftp-uploaded", refreshUploaded);
    return () => {
      disposed = true;
      window.removeEventListener("sftp-uploaded", refreshUploaded);
      void un.then((fn) => fn());
    };
  }, [visible, ask]);

  async function run(i: number, move: boolean, items = panes[i].chosen) {
    if (!visible || !enabled || running.current || !items.length || document.querySelector(".modal-mask")) return;
    const controller = new AbortController();
    running.current = controller;
    const from = panes[i],
      to = panes[1 - i];
    setPhase("Checking…");
    try {
      await transferItems(from, to, items, move, ask, setPhase, controller.signal);
    } catch (e) {
      showToast(controller.signal.aborted ? "Stopped before removing originals." : errorMessage(e));
    } finally {
      running.current = null;
      setPhase("");
      for (const p of latest.current) {
        if (root.current?.getClientRects().length && p.connected && !p.loading) void p.refresh();
        if (p.source && p.connected) {
          const st = useStore.getState();
          if (st.files[p.source]?.path === p.path) void st.listFiles(p.source, p.path, "refresh");
        }
      }
      if (root.current?.getClientRects().length && document.activeElement === document.body) focus(i);
    }
  }
  return (
    <div
      ref={root}
      className="files-card dual-files"
      hidden={!visible}
      onKeyDown={(e) => {
        if (
          e.defaultPrevented ||
          (e.target as HTMLElement).closest(".route-popover") ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          e.nativeEvent.isComposing ||
          document.querySelector(".modal-mask") ||
          (e.target as HTMLElement).closest('[role="menu"], [role="listbox"]')
        )
          return;
        if (e.key === "Tab" && (e.target as HTMLElement).matches(".pane-list") && !e.shiftKey) {
          e.preventDefault();
          focus(1 - side);
        }
        if (e.key === "F5" || e.key === "F6") {
          e.preventDefault();
          if (!e.repeat && !(e.target instanceof HTMLInputElement)) void run(side, e.key === "F6");
        }
      }}
      onPointerDownCapture={() => {
        drag.current = null;
        setDrop(undefined);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || !(e.buttons & 1) || (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6 && !d.active)) return;
        if (!d.active) {
          d.active = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        setDrop(hit(e.clientX, e.clientY) === 1 - d.side ? 1 - d.side : undefined);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        setDrop(undefined);
        if (
          d?.active &&
          hit(e.clientX, e.clientY) === 1 - d.side &&
          d.path === panes[d.side].path &&
          d.destination === panes[1 - d.side].path
        )
          void run(d.side, false, d.items);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setDrop(undefined);
      }}
    >
      {properties && <PaneProperties file={properties} close={() => info(undefined)} refresh={refresh} />}
      {folders && <FolderCompare roots={folders} close={() => compareFolders(undefined)} refresh={refresh} />}
      {files && <CompareFiles files={files} close={() => compareFiles(undefined)} refresh={refresh} />}
      {archive && <ArchiveBrowser archive={archive} close={() => browse(undefined)} refresh={refresh} />}
      <div className="dual-actions">
        <AppButton quiet className="dual-mode" title="Single pane" aria-label="Dual pane, switch to single pane"
          onClick={close} disabled={!!phase}>
          <Columns2 size={17} /> Dual pane
        </AppButton>
        <div className="glass-ui dual-compare">
          <GlassDropdownMenu {...menuProps("compare")}>
            <GlassButtonGroup size="sm" aria-label="Comparison">
              <GlassButtonGroupItem disabled={!!phase || (!comparingFiles && !enabled)}
                onClick={comparingFiles ? openFiles : openFolders}>
                {comparingFiles ? <FileDiff /> : <GitCompare />}
                {comparingFiles ? "Compare files" : "Compare folders"}
              </GlassButtonGroupItem>
              <GlassButtonGroupSeparator />
              <GlassDropdownMenuTrigger asChild>
                <GlassButtonGroupItem aria-label="Comparison options" title="Comparison options">
                  <ChevronDown />
                </GlassButtonGroupItem>
              </GlassDropdownMenuTrigger>
            </GlassButtonGroup>
            <GlassDropdownMenuContent className="file-menu" align="end" aria-label="Comparison options">
              <GlassDropdownMenuItem disabled={!enabled} onSelect={openFolders}>
                <GitCompare /> Compare folders
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem disabled={!comparingFiles || !!phase} onSelect={openFiles}>
                <FileDiff /> Compare files
              </GlassDropdownMenuItem>
              {!pair && <p className="compare-hint">Select one regular file in each pane to compare files.</p>}
            </GlassDropdownMenuContent>
          </GlassDropdownMenu>
        </div>
        <AppButton quiet className="icon-btn" title={full ? "Dock SFTP" : "Open in SFTP tab"}
          onClick={() => setFilesMode(full ? "dock" : "tab")}>
          {full ? <PanelBottom size={17} /> : <SquareArrowOutUpRight size={16} />}
        </AppButton>
        <AppButton quiet className="icon-btn" title="Hide SFTP" onClick={() => setFilesMode("hidden")}>
          <X size={17} />
        </AppButton>
      </div>
      <div className="dual-grid">
        {panes.map((pane, i) => (
          <section
            key={i}
            aria-label={i ? "Right pane" : "Left pane"}
            data-file-pane={i}
            data-destination={enabled && !!active.chosen.length && side !== i || undefined}
            className={[side === i ? "current" : "", drop === i ? "drop-target" : ""].join(" ")}
            onFocus={() => setSide(i)}
            onPointerDown={() => setSide(i)}
          >
            <PaneToolbar side={i ? "Right" : "Left"} pane={pane} busy={!!phase} />
            <PaneList
              archive={(file) => {
                if (!phase) browse({ file, folder: locationOf(pane) });
              }}
              pane={pane}
              begin={(e, f) => {
                if (e.button !== 0 || !enabled) return;
                drag.current = {
                  x: e.clientX,
                  y: e.clientY,
                  side: i,
                  path: pane.path,
                  destination: panes[1 - i].path,
                  active: false,
                  items: pane.selection.includes(f.path) ? pane.chosen : [f],
                };
              }}
            />
          </section>
        ))}
      </div>
      <footer className="dual-footer">
        <div role="status" id={targetId} className="transfer-target">
          {phase || (left.source === null && right.source === null ? "Choose a server" :
            enabled && selected > 0 ? (
              <div className="transfer-route">
                <span>{selected} selected</span>
                <Direction size={15} aria-hidden="true" />
                <div className="route-summary" title={destination}>
                  <strong>To {side ? "Left" : "Right"} · {label(target.source)}</strong>
                  <span dir="rtl"><bdi dir="ltr">{target.path}</bdi></span>
                </div>
                <div className="glass-ui route-details">
                  <GlassPopover {...menuProps("route")}>
                    <GlassPopoverTrigger aria-label="Transfer details" title="Show full paths">
                      <ChevronDown />
                    </GlassPopoverTrigger>
                    <GlassPopoverContent className="route-popover" side="top" sideOffset={8}>
                      <GlassPopoverTitle>Transfer details</GlassPopoverTitle>
                      <div className="route-paths">
                        <strong>From {label(active.source)}</strong><bdi>{active.path}</bdi>
                        <strong>To {label(target.source)}</strong><bdi>{target.path}</bdi>
                      </div>
                    </GlassPopoverContent>
                  </GlassPopover>
                </div>
              </div>
            ) : (
              <div className="pane-counts">
                {panes.map((pane, i) => (
                  <span key={i}>
                    {pane.chosen.length ? pane.chosen.length + " selected"
                      : pane.rows.length + (pane.rows.length === 1 ? " item" : " items")}
                  </span>
                ))}
              </div>
            ))}
          {panes.map((pane, i) => !!pane.listing?.skipped && (
            <span key={i}> · {i ? "Right" : "Left"} · {pane.listing.skipped} unavailable</span>
          ))}
        </div>
        {phase === "Verifying copies…" && (
          <AppButton className="pane-action" onClick={() => running.current?.abort()}>Keep originals</AppButton>
        )}
        {!phase && selected === 1 && !active.chosen[0].is_symlink && (
          <>
            {archiveFile(active.chosen[0]) && (
              <AppButton quiet className="pane-action archive-action" title="Browse archive" aria-label="Browse archive"
                disabled={!active.ready} onClick={() => browse({ file: active.chosen[0], folder: locationOf(active) })}>
                <FileArchive size={16} /><span>Browse archive</span>
              </AppButton>
            )}
            <AppButton quiet className="icon-btn" title="Item properties" disabled={!active.ready}
              onClick={() => info({ source: active.source, item: active.chosen[0] })}>
              <Info size={16} />
            </AppButton>
          </>
        )}
        {enabled && selected > 0 && (
          <div className="glass-ui transfer-buttons">
            <GlassButtonGroup size="sm" aria-label="Transfer selection">
              <GlassButtonGroupItem title={"Copy to " + destination} aria-describedby={targetId}
                aria-keyshortcuts="F5" onClick={() => run(side, false)}>
                Copy <kbd>F5</kbd>
              </GlassButtonGroupItem>
              <GlassButtonGroupSeparator />
              <GlassButtonGroupItem title={"Move to " + destination} aria-describedby={targetId}
                aria-keyshortcuts="F6" onClick={() => run(side, true)}>
                Move <kbd>F6</kbd>
              </GlassButtonGroupItem>
            </GlassButtonGroup>
          </div>
        )}
      </footer>
    </div>
  );
}
