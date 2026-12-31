import { diffArrays, diffWordsWithSpace } from "diff";

export type Block = {
  left: string;
  right: string;
  a: number;
  b: number;
  changed: boolean;
  words?: ReturnType<typeof words>;
};
export function words(left: string, right: string) {
  if (left.length + right.length > 4096) return;
  return diffWordsWithSpace(left, right, { maxEditLength: 256, timeout: 25 });
}
export function compare(left: string, right: string, ignore = false) {
  const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const l = lines(left),
    r = lines(right);
  const norm = (s: string) => s.replace(/\s+/g, "");
  const changes = diffArrays(ignore ? l.map(norm) : l, ignore ? r.map(norm) : r, {
    maxEditLength: 3000,
    timeout: 900,
  });
  if (!changes || changes.length > 6000) return [{ left, right, a: 0, b: 0, changed: left !== right }] as Block[];
  const blocks: Block[] = [];
  let a = 0,
    b = 0,
    i = 0,
    j = 0;
  for (const part of changes) {
    const changed = part.added || part.removed;
    let block = blocks.at(-1);
    if (!block || block.changed !== changed) {
      block = { left: "", right: "", a, b, changed };
      blocks.push(block);
    }
    if (!part.added) {
      const text = l.slice(i, i + part.count).join("");
      i += part.count;
      a += text.length;
      block.left += text;
    }
    if (!part.removed) {
      const text = r.slice(j, j + part.count).join("");
      j += part.count;
      b += text.length;
      block.right += text;
    }
  }
  for (const block of blocks)
    if (block.changed && block.left && block.right) block.words = words(block.left, block.right);
  return blocks;
}
