import { useEffect, useRef, useState, type KeyboardEventHandler, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Columns2, Maximize2, Minimize2, X } from "lucide-react";
import "./fileSheet.css";
import "./comparison.css";

export function Sheet({
  title,
  children,
  busy,
  close,
  comparison,
  onKeyDown,
}: {
  title: string;
  children: ReactNode;
  busy?: boolean;
  close: () => void;
  comparison?: ReactNode;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
}) {
  const [full, expand] = useState(false);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    ref.current?.focus();
    return () => {
      if (active instanceof HTMLElement) active.focus();
    };
  }, []);
  // Expanding context and applying a change can remove the focused button.
  // Retain keyboard navigation in the sheet when that happens.
  function retainFocus() {
    if (comparison && document.activeElement === document.body) ref.current?.focus({ preventScroll: true });
  }
  useEffect(retainFocus);
  return createPortal(
    <div
      className="modal-mask tools"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !busy) close();
        if (e.key === "Tab") {
          const nodes = ref.current?.querySelectorAll<HTMLElement>(
            "button:enabled,input:enabled,textarea:enabled,select:enabled",
          );
          if (!nodes?.length) return;
          const first = nodes[0],
            last = nodes[nodes.length - 1];
          if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }}
    >
      <section
        ref={ref}
        tabIndex={-1}
        className={"modal fs-sheet" + (comparison ? " cmp" : "") + (full ? " cmp-full" : "")}
        onKeyDown={onKeyDown}
        onClick={retainFocus}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="fs-bar">
          <h2 className={comparison ? "cmp-title" : "spacer"}>
            {comparison && <Columns2 size={17} />}
            {title}
          </h2>
          {comparison}
          {comparison && (
            <button title={full ? "Restore size" : "Maximize comparison"} onClick={() => expand(!full)}>
              {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          )}
          <button disabled={busy} title={"Close " + title.toLowerCase()} onClick={close}>
            <X size={16} />
          </button>
        </header>
        {children}
      </section>
    </div>,
    document.body,
  );
}
