import { AppButton } from "./AppButton";
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import BranchedMenu, { type BranchItem } from "./BranchedMenu";
import * as api from "../api";
import { errorMessage } from "../errors";
import { baseName } from "../util";
import type { FileEntry } from "../types";

type Node = { open: boolean; loading: boolean; error: string | null; kids: FileEntry[] | null };

/** Folder tree beside the file list: lazy-loads subfolders and expands the ancestors of the current path (including its parent). */
export default function FileTree({
  sid,
  currentPath,
  onNavigate,
  width,
  hidden = false,
  section = false,
}: {
  sid: string;
  currentPath: string;
  onNavigate: (p: string) => void;
  width: number;
  hidden?: boolean;
  section?: boolean;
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
    let cancelled = false;
    (async () => {
      for (const p of chain) {
        if (cancelled) return;
        const n = ref.current[p];
        if (!n?.open) patch(p, { open: true });
        if (!n?.kids && !n?.loading) await load(p);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPath, sid]);

  const folder = (path: string): BranchItem => {
    const node = nodes[path];
    const kids = node?.kids?.filter(k => hidden || !k.name.startsWith(".") || currentPath === k.path || currentPath.startsWith(k.path + "/"));
    return {
      value: path,
      label: path === "/" ? "/" : baseName(path),
      open: !!node?.open,
      children: () => kids?.map(k => folder(k.path)) ?? [],
      detail: node?.loading && !node.kids ? "Loading…" : node?.error ? (
        <AppButton className="btn-mini" title={node.error} onClick={() => load(path)}>Retry</AppButton>
      ) : kids?.length === 0 ? "No subfolders" : null,
    };
  };

  return (
    <div className="file-tree" style={{ width }}>
      <BranchedMenu label={section ? "Folders" : undefined} items={[folder("/")]}
        active={currentPath} onSelect={onNavigate} onToggle={setOpen} />
    </div>
  );
}
