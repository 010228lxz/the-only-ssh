import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Item, type Listing, type Source, provider } from "../paneFiles";
import { useStore } from "../store";
import { terminals } from "../util";
import { errorMessage } from "../errors";

const names = new Intl.Collator(undefined, { numeric: true });

export function useFilePane(initial: Source, visible: boolean) {
  const [source, setSource] = useState(initial);
  const [listing, setListing] = useState<Listing>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selection, select] = useState<string[]>([]);
  const [hidden, showHidden] = useState(false);
  const [follow, setFollow] = useState(false);
  const connected = useStore((s) => source === null || s.sessions.some((x) => x.id === source && x.connected));
  const request = useRef(0);
  const current = useRef<Listing | undefined>(undefined);
  const anchor = useRef("");
  const load = useCallback(
    async (path: string, refresh = false) => {
      const id = ++request.current;
      setLoading(true);
      setError("");
      if (!refresh) select([]);
      try {
        const result = await provider(source).list(path);
        if (id !== request.current) return;
        current.current = result;
        setListing(result);
        if (refresh) {
          const paths = new Set(result.entries.map((f) => f.path));
          select((selected) => selected.filter((p) => paths.has(p)));
        }
      } catch (e) {
        if (id === request.current) setError(errorMessage(e));
      } finally {
        if (id === request.current) setLoading(false);
      }
    },
    [source],
  );

  useEffect(() => {
    if (!connected || !visible) return;
    const start = source === null ? "" : (useStore.getState().files[source]?.path ?? ".");
    const cwd = () => (source !== null && follow ? terminals.get(source)?.cwd : undefined);
    let last = cwd();
    void load(last || current.current?.path || start, true);
    const sync = () => {
      const next = cwd();
      if (next && next !== last) void load(next);
      last = next;
    };
    window.addEventListener("terminal-directory", sync);
    return () => {
      ++request.current;
      window.removeEventListener("terminal-directory", sync);
    };
  }, [source, connected, visible, load, follow]);

  function change(next: Source) {
    if (next === source) return;
    ++request.current;
    current.current = undefined;
    setListing(undefined);
    setSource(next);
    setError("");
    setFollow(false);
    select([]);
    anchor.current = "";
  }
  function toggleFollow() {
    if (!follow && source && !terminals.get(source)?.cwd)
      useStore.getState().showToast("Waiting for the shell to report a folder via OSC 7");
    setFollow(!follow);
  }
  const rows = useMemo(
    () =>
      (listing?.entries ?? [])
        .filter((f) => hidden || !f.name.startsWith("."))
        .sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || names.compare(a.name, b.name)),
    [listing, hidden],
  );
  const chosen = useMemo(() => {
    const paths = new Set(selection);
    return rows.filter((f) => paths.has(f.path));
  }, [rows, selection]);
  function choose(f: Item, e: React.MouseEvent | React.KeyboardEvent) {
    const first = rows.findIndex((row) => row.path === anchor.current);
    const end = rows.indexOf(f);
    if (e.shiftKey && first >= 0)
      select(rows.slice(Math.min(first, end), Math.max(first, end) + 1).map((r) => r.path));
    else {
      anchor.current = f.path;
      select(
        e.metaKey || e.ctrlKey
          ? selection.includes(f.path)
            ? selection.filter((p) => p !== f.path)
            : [...selection, f.path]
          : [f.path],
      );
    }
  }
  const path = listing?.path ?? "";
  const refresh = () => load(path || (source === null ? "" : "."), true);
  const ready = !!path && !loading && connected && !error;
  return {
    source,
    change,
    path,
    listing,
    ready,
    connected,
    error,
    loading,
    load,
    refresh,
    follow,
    toggleFollow,
    hidden,
    showHidden,
    rows,
    selection,
    select,
    choose,
    chosen,
  };
}
export type Pane = ReturnType<typeof useFilePane>;
