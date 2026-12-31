import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { ArrowLeft, ArrowRight, ChevronsUpDown } from "lucide-react";
import type { Pair, Side } from "../compare";
import type { Block } from "../textDiff";
import { marked } from "./TextDiff";
import { highlightSource } from "./SourceView";

const lineHeight = 22;
const context = 4;
const lines = (s: string) => (s.match(/\n/g)?.length ?? 0) + Number(!!s && !s.endsWith("\n"));
type Band = {
  block: Block;
  start: Pair<number>;
  count: Pair<number>;
  height: number;
  change?: number;
  kind?: "modified" | "added" | "removed";
  hidden?: number;
};

// Keep the original blocks and byte-for-byte contents for merges. Only the
// display slices common context and pads the shorter side of a change.
function layout(blocks: Block[], collapse: boolean) {
  const bands: Band[] = [];
  const start: Pair<number> = [1, 1];
  let change = 0;
  function append(block: Block, count: Pair<number>, hidden?: number) {
    const band: Band = {
      block,
      start: [...start],
      count,
      height: (hidden ? 1 : Math.max(...count)) * lineHeight,
      hidden,
    };
    if (block.changed) {
      band.change = change++;
      band.kind = !block.left ? "added" : !block.right ? "removed" : "modified";
    }
    bands.push(band);
    start[0] += count[0];
    start[1] += count[1];
  }
  for (const block of blocks) {
    const count: Pair<number> = [lines(block.left), lines(block.right)];
    if (collapse && !block.changed && count[0] > 2 * context + 2 && blocks.length > 1) {
      const head = (s: string) => s.split("\n", context).join("\n") + "\n";
      const tail = (s: string) => {
        let at = s.length;
        for (let i = 0; i < context; i++) at = s.lastIndexOf("\n", at - 2) + 1;
        return s.slice(at);
      };
      const hidden = count[0] - 2 * context;
      append({ ...block, left: head(block.left), right: head(block.right) }, [context, context]);
      append(block, [hidden, hidden], hidden);
      append({ ...block, left: tail(block.left), right: tail(block.right) }, [context, context]);
    } else append(block, count);
  }
  return bands;
}

const Code = memo(function Code({
  band,
  side,
  language,
  expand,
}: {
  band: Band;
  side: Side;
  language: string;
  expand: () => void;
}) {
  if (band.hidden)
    return (
      <button className="cmp-fold" onClick={expand}>
        <ChevronsUpDown size={13} />
        {band.hidden} unchanged lines
      </button>
    );
  const { block } = band;
  const text = side ? block.right : block.left;
  if (!text) return <div className="cmp-anchor" />;
  const count = band.count[side];
  const html = language && highlightSource(text, language);
  return (
    <div className="cmp-source" style={{ height: count * lineHeight }}>
      <pre className="cmp-numbers" aria-hidden="true">
        {count <= 30000
          ? Array.from({ length: count }, (_, n) => n + band.start[side]).join("\n")
          : band.start[side]}
      </pre>
      <div className="cmp-code">
        {html ? <pre dangerouslySetInnerHTML={{ __html: html }} /> : <pre>{text}</pre>}
        {block.words && (
          <pre className="cmp-words" aria-hidden="true">
            {marked(block, !!side)}
          </pre>
        )}
      </div>
    </div>
  );
});

export default function DiffPanes({
  blocks,
  cursor,
  current,
  jump,
  languages,
  collapse,
  expand,
  saving,
  merge,
}: {
  blocks: Block[];
  cursor: { index: number };
  current: number;
  jump: (index: number) => void;
  languages: Pair<string>;
  collapse: boolean;
  expand: () => void;
  saving: boolean;
  merge: (block: Block, destination: Side, index: number) => void;
}) {
  const bands = useMemo(() => layout(blocks, collapse), [blocks, collapse]);
  const panes = useRef<Pair<HTMLDivElement | null>>([null, null]);
  const middle = useRef<HTMLDivElement>(null);
  function sync(source: HTMLDivElement) {
    for (const pane of [...panes.current, middle.current])
      if (pane && pane !== source && pane.scrollTop !== source.scrollTop) pane.scrollTop = source.scrollTop;
  }
  useLayoutEffect(() => {
    const pane = panes.current[0];
    const focus = pane?.querySelector<HTMLElement>(".cmp-current");
    if (pane && focus) {
      pane.scrollTop = focus.offsetTop - Math.max(lineHeight, (pane.clientHeight - focus.clientHeight) / 2);
      sync(pane);
    }
  }, [cursor, current, bands]);

  const style = (band: Band) => ({
    className: "cmp-band" + (band.change === current ? " cmp-current" : ""),
    "data-diff": band.kind,
    style: { height: band.height },
  });
  function pane(side: Side) {
    return (
      <div
        className="cmp-editor"
        ref={(node) => {
          panes.current[side] = node;
        }}
        role="region"
        aria-label={side ? "Right file" : "Left file"}
        onScroll={(e) => sync(e.currentTarget)}
      >
        <div className="cmp-content">
          {bands.map((band, i) => (
            <div key={i} {...style(band)}>
              <Code band={band} side={side} language={languages[side]} expand={expand} />
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="cmp-diff" style={{ lineHeight: lineHeight + "px" }}>
      {pane(0)}
      <div className="cmp-bridge" ref={middle} onScroll={(e) => sync(e.currentTarget)}>
        {bands.map((band, i) => {
          const [a, b] = band.count.map((n) => n * lineHeight);
          return (
            <div key={i} {...style(band)}>
              {band.change !== undefined && (
                <>
                  <svg
                    className="cmp-link"
                    aria-hidden="true"
                    viewBox={`0 0 60 ${band.height}`}
                    preserveAspectRatio="none"
                  >
                    <path d={`M0 0H60V${b} C30 ${b} 30 ${a} 0 ${a}Z`} />
                  </svg>
                  <div className="cmp-arrows">
                    <button
                      title="Copy change to right"
                      disabled={saving}
                      onClick={() => merge(band.block, 1, band.change!)}
                    >
                      <ArrowRight size={15} />
                    </button>
                    <button
                      title="Copy change to left"
                      disabled={saving}
                      onClick={() => merge(band.block, 0, band.change!)}
                    >
                      <ArrowLeft size={15} />
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      {pane(1)}
      <div className="cmp-map" aria-label="Change locations">
        {bands.map((band, i) => (
          <div key={i} style={{ flexGrow: band.height }}>
            {band.change !== undefined && (
              <button
                data-diff={band.kind}
                title={"Go to change " + (band.change + 1)}
                aria-current={current === band.change}
                onClick={() => jump(band.change!)}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
