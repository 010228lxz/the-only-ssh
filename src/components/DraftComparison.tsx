import { AppButton } from "./AppButton";
import { useMemo, useRef } from "react";
import { ArrowRight } from "lucide-react";

type Block = { remote: string; local: string; start: number; changed: boolean };

// Compare complete lines, retaining the original terminators when copying a
// change. Trim common edges first. Fall back to one replacement for large
// differences to bound memory use.
function compare(remote: string, local: string): Block[] {
  if (remote === local) return [{ remote, local, start: 0, changed: false }];
  if (remote.length + local.length > 256 * 1024)
    return [{ remote, local, start: 0, changed: true }];
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const a = lines(remote), b = lines(local);
  let i = 0, j = 0, offset = 0;
  const blocks: Block[] = [];
  function push(endA: number, endB: number, changed: boolean) {
    if (endA === i && endB === j) return;
    const left = a.slice(i, endA).join("");
    const right = b.slice(j, endB).join("");
    blocks.push({ remote: left, local: right, start: offset, changed });
    offset += right.length;
    i = endA;
    j = endB;
  }
  let prefix = 0, m = a.length, n = b.length;
  while (prefix < m && prefix < n && a[prefix] === b[prefix]) prefix++;
  while (m > prefix && n > prefix && a[m - 1] === b[n - 1]) { m--; n--; }
  push(prefix, prefix, false);
  const width = n - prefix + 1;
  const size = (m - prefix + 1) * width;
  if (size <= 500_000) {
    const lengths = new Uint16Array(size);
    const at = (x: number, y: number) => (x - prefix) * width + y - prefix;
    for (let x = m - 1; x >= prefix; x--) {
      for (let y = n - 1; y >= prefix; y--) {
        lengths[at(x, y)] = a[x] === b[y] ? 1 + lengths[at(x + 1, y + 1)] :
          Math.max(lengths[at(x + 1, y)], lengths[at(x, y + 1)]);
      }
    }
    let x = prefix, y = prefix;
    while (x < m && y < n) {
      if (a[x] === b[y]) {
        push(x, y, true);
        do { x++; y++; } while (x < m && y < n && a[x] === b[y]);
        push(x, y, false);
      } else if (lengths[at(x + 1, y)] >= lengths[at(x, y + 1)]) x++;
      else y++;
    }
  }
  push(m, n, true);
  push(a.length, b.length, false);
  return blocks;
}

type Props = { remote: string; local: string; change: (value: string) => void; accept: () => void };

export default function DraftComparison({ remote, local, change, accept }: Props) {
  const original = useRef(local);
  const blocks = useMemo(() => compare(remote, local), [remote, local]);
  return <section className="draft-comparison" aria-label="Compare remote file and draft">
    <div className="draft-summary">
      <span>The remote file changed. Use the arrows to copy server changes into your draft. Review before saving.</span>
      {local !== original.current &&
        <AppButton className="btn-mini" onClick={() => change(original.current)}>Reset merge</AppButton>}
      <AppButton className="btn-mini" onClick={accept}>Edit merged draft</AppButton>
    </div>
    <div className="draft-headings"><b>Server now</b><b>Your draft</b></div>
    <div className="draft-rows" tabIndex={0}>
      {blocks.map(({ remote: left, local: right, changed, start }, index) =>
        <div key={index} className={changed ? "different" : ""}>
          <pre>{left}</pre>
          <div>{changed && <AppButton className="icon-btn" title="Use server change" onClick={() =>
            change(local.slice(0, start) + left + local.slice(start + right.length))}>
            <ArrowRight />
          </AppButton>}</div>
          <pre>{right}</pre>
        </div>)}
    </div>
  </section>;
}
