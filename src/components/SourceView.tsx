import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import hljs from "highlight.js/lib/core";
import python from "highlight.js/lib/languages/python";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import yaml from "highlight.js/lib/languages/yaml";
import ini from "highlight.js/lib/languages/ini";
import markdown from "highlight.js/lib/languages/markdown";
import rust from "highlight.js/lib/languages/rust";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import sql from "highlight.js/lib/languages/sql";
import go from "highlight.js/lib/languages/go";

for (const [name, grammar] of Object.entries({
  python,
  javascript,
  typescript,
  bash,
  json,
  yaml,
  ini,
  markdown,
  rust,
  xml,
  css,
  sql,
  go,
})) {
  hljs.registerLanguage(name, grammar);
}
hljs.registerAliases(["conf", "env", "cfg"], { languageName: "ini" });

export function highlightSource(source: string, extension: string) {
  if (source.length > 65536 || !hljs.getLanguage(extension)) return null;
  // Only highlight.js output enters the HTML sink. Markdown and HTML are source text.
  return hljs.highlight(source, { language: extension, ignoreIllegals: true }).value;
}

export default function SourceView({
  text,
  extension,
  change,
  tail,
  label = "Edit remote file",
  disabled,
  autoFocus = true,
  initialOffset,
}: {
  text: string;
  extension: string;
  change?: (value: string) => void;
  tail: boolean;
  label?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  initialOffset?: number;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const code = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const source = text.replace(/\r\n?/g, "\n");
  const highlighted = useMemo(() => highlightSource(source + "\n", extension), [source, extension]);
  useLayoutEffect(() => {
    const input = scroll.current?.querySelector("textarea");
    if (!input || !initialOffset) return;
    // Enter edit mode at the selected change. Textarea offsets always use LF.
    const before = text.slice(0, initialOffset).replace(/\r\n?/g, "\n");
    input.setSelectionRange(before.length, before.length);
    const line = before.match(/\n/g)?.length ?? 0;
    input.scrollTop = line * parseFloat(getComputedStyle(input).lineHeight) - input.clientHeight / 2;
  }, []);
  useEffect(() => {
    if (tail && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [tail, source]);
  const count = source.split("\n").length;
  return (
    <div ref={scroll} className={`source-view ${change ? "writing" : ""}`}>
      <pre ref={gutter} aria-hidden="true" className="line-nums">
        {count <= 30000 ? Array.from({ length: count }, (_, i) => i + 1).join("\n") : ""}
      </pre>
      {highlighted ? (
        <pre
          ref={code}
          className="source-code"
          aria-hidden={!!change}
          dangerouslySetInnerHTML={{ __html: highlighted }}
        />
      ) : (
        <pre ref={code} className="source-code" aria-hidden={!!change}>
          {source + "\n"}
        </pre>
      )}
      {change && (
        <textarea
          autoFocus={autoFocus}
          disabled={disabled}
          aria-label={label}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={source}
          wrap="off"
          onScroll={(e) => {
            if (code.current)
              code.current.style.transform = `translate(${-e.currentTarget.scrollLeft}px,${-e.currentTarget.scrollTop}px)`;
            if (gutter.current)
              gutter.current.style.transform = `translateY(${-e.currentTarget.scrollTop}px)`;
          }}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </div>
  );
}
