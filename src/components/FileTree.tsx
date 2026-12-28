import { AppButton } from "./AppButton";
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { usePresence } from "./usePresence";
import * as api from "../api";
import { errorMessage } from "../errors";
import { baseName } from "../util";
import type { FileEntry } from "../types";

function Children({ open, children }: { open: boolean; children: React.ReactNode }) {
  const visible = usePresence(open);
  return visible ? <div className="collapsible tree-children" aria-hidden={!open} inert={!open}>
    <div>{children}</div></div> : null;
}

type Node = { open: boolean; loading: boolean; error: string | null; kids: FileEntry[] | null };

const TreeFolder = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
    <path
      d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.3 1.5h5.9c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z"
      fill="#64a8ff"
      opacity="0.85"
    />
  </svg>
);

/** Folder tree beside the file list: lazy-loads subfolders and expands the ancestors of the current path (including its parent). */
export default function FileTree({
  sid,
  currentPath,
  onNavigate,
  width,
  hidden = false,
}: {
  sid: string;
  currentPath: string;
  onNavigate: (p: string) => void;
  width: number;
  hidden?: boolean;
}) {
  const [nodes, setNodes] = useState<Record<string, Node>>({});
  const ref = useRef(nodes);
  const listing = useStore(s => s.files[sid]);
  useEffect(() => {
    ref.current = nodes;
  }, [nodes]);

  const patch = (p: string, n: Partial<Node>) =>
    setNodes((s) => ({
      ...s,
      [p]: { ...(s[p] ?? { open: false, loading: false, error: null, kids: null }), ...n },
    }));

  const load = async (p: string) => {
    patch(p, { loading: true, error: null });
    try {
      const r = await api.sftpList(sid, p);
      const kids = r.entries.filter((e) => e.is_dir).sort((a, b) => a.name.localeCompare(b.name));
      patch(p, { loading: false, kids });
    } catch (e) {
      patch(p, { loading: false, error: errorMessage(e) });
    }
  };

  const setOpen = (p: string, open: boolean) => {
    patch(p, { open });
    if (open) {
      const n = ref.current[p];
      if (!n || (!n.kids && !n.loading)) load(p);
    }
  };

  // New session: reset the tree
  useEffect(() => {
    setNodes({});
    ref.current = {};
    load("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid]);

  // Refresh the current folder after mutations without resetting other expanded branches.
  useEffect(() => {
    if (!listing || listing.loading || listing.error) return;
    const kids = listing.entries.filter(e => e.is_dir).sort((a, b) => a.name.localeCompare(b.name));
    patch(listing.path, { kids, error: null, loading: false });
  }, [listing]);

  // Current path changed: expand its ancestors so the parent folder stays visible
  useEffect(() => {
    const parts = currentPath.split("/").filter(Boolean);
    const chain = ["/", ...parts.map((_, i) => "/" + parts.slice(0, i + 1).join("/"))];
    (async () => {
      for (const p of chain) {
        const n = ref.current[p];
        if (!n) {
          patch(p, { open: true });
          await load(p);
        } else if (!n.open) {
          patch(p, { open: true });
          if (!n.kids && !n.loading) await load(p);
        } else if (!n.kids && !n.loading) {
          await load(p);
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPath, sid]);

  const renderNode = (p: string, depth: number) => {
    const n = nodes[p];
    const pad = 6 + depth * 12;
    const detailIndent = `min(${pad + 24}px, 55%)`;
    return (
      <div key={p}>
        <div
          className={`ft-row ${p === currentPath ? "current" : ""}`}
          style={{ paddingLeft: `min(${pad}px, 45%)` }}
          data-folder={p}
          title={p}
          onClick={() => onNavigate(p)}
        >
          <AppButton quiet
            className={`ft-chev ${n?.open ? "open" : ""} ${n?.loading ? "loading" : ""}`}
            title={n?.open ? "Collapse" : "Expand"}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(p, !n?.open);
            }}
          >
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M6 3.5l5 4.5-5 4.5" />
            </svg>
          </AppButton>
          <span className="ft-ico">
            <TreeFolder />
          </span>
          <span className="ft-name">{p === "/" ? "/" : baseName(p)}</span>
        </div>
        <Children open={!!n?.open}>
            {n?.loading && !n.kids && (
              <div className="ft-empty" style={{ paddingLeft: detailIndent }}>
                Loading…
              </div>
            )}
            {n?.error && (
              <div className="ft-empty" style={{ paddingLeft: detailIndent }}>
                <AppButton className="btn-mini" onClick={() => load(p)}>
                  Retry
                </AppButton>
              </div>
            )}
            {n?.kids && n.kids.length === 0 && (
              <div className="ft-empty" style={{ paddingLeft: detailIndent }}>
                No subfolders
              </div>
            )}
            {n?.kids?.filter((k) => hidden || !k.name.startsWith(".")).map((k) => renderNode(k.path, depth + 1))}
        </Children>
      </div>
    );
  };

  return (
    <div className="file-tree" style={{ width }}>
      {renderNode("/", 0)}
    </div>
  );
}
