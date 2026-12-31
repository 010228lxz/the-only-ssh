import { useEffect, useMemo, useState } from "react";
import { compare, words, type Block } from "../textDiff";
export function useDiff(left: string, right: string, ignore = false) {
  const large = left.length + right.length > 32000;
  const [result, set] = useState<{ left: string; right: string; ignore: boolean; blocks: Block[] }>();
  useEffect(() => {
    if (!large) return;
    const worker = new Worker(new URL("../diff.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e) => set({ left, right, ignore, blocks: e.data });
    worker.onerror = () =>
      set({ left, right, ignore, blocks: [{ left, right, a: 0, b: 0, changed: left !== right }] });
    worker.postMessage({ left, right, ignore });
    return () => worker.terminate();
  }, [left, right, ignore, large]);
  const small = useMemo(() => (large ? undefined : compare(left, right, ignore)), [left, right, ignore, large]);
  return (
    small ??
    (result?.left === left && result.right === right && result.ignore === ignore ? result.blocks : undefined)
  );
}
export function marked(block: Block, right: boolean) {
  const parts = block.words;
  if (!parts) return right ? block.right : block.left;
  return parts.map((part, i) =>
    right ? (
      part.removed ? null : part.added ? (
        <mark key={i}>{part.value}</mark>
      ) : (
        part.value
      )
    ) : part.added ? null : part.removed ? (
      <mark key={i}>{part.value}</mark>
    ) : (
      part.value
    ),
  );
}
// Git already supplies the line hunks. Highlight paired replacement lines with
// the same word comparator, retaining the patch headers and +/- markers.
export function Patch({ text }: { text: string }) {
  const lines = useMemo(() => {
    const lines = text.split("\n");
    return lines.map((line, i) => {
      const next = lines[i + 1],
        prev = lines[i - 1];
      const plus = line.startsWith("+"),
        minus = line.startsWith("-");
      const other = plus ? prev : next;
      const pair = i < 2000 && ((plus && other?.startsWith("-")) || (minus && other?.startsWith("+")));
      const block = pair
        ? {
            left: (plus ? other : line).slice(1),
            right: (plus ? line : other).slice(1),
            a: 0,
            b: 0,
            changed: true,
          }
        : null;
      return (
        <span key={i} className={plus ? "online" : minus ? "hot" : ""}>
          {block ? (
            <>
              {line[0]}
              {marked({ ...block, words: words(block.left, block.right) }, plus)}
            </>
          ) : (
            line
          )}
          {"\n"}
        </span>
      );
    });
  }, [text]);
  return <pre>{lines}</pre>;
}
