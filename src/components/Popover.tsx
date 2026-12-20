import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function usePresence(open: boolean) {
  const [present, setPresent] = useState(open);
  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    const timer = setTimeout(() => setPresent(false), 160);
    return () => clearTimeout(timer);
  }, [open]);
  return open || present;
}

export type Anchor = { x: number; y: number };
export const below = (button: HTMLElement): Anchor => {
  const box = button.getBoundingClientRect();
  return { x: box.left, y: box.bottom + 8 };
};

export default function Popover({
  at,
  close,
  children,
}: {
  at: Anchor | null;
  close: () => void;
  children: ReactNode;
}) {
  const present = usePresence(!!at);
  const ref = useRef<HTMLDivElement>(null);
  const content = useRef(children);
  if (at) content.current = children;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !at) return;
    el.style.left = Math.max(8, Math.min(at.x, innerWidth - el.offsetWidth - 8)) + "px";
    el.style.top = Math.max(8, Math.min(at.y, innerHeight - el.offsetHeight - 8)) + "px";
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [at]);
  useEffect(() => {
    if (!at) return;
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Tab") close();
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    };
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", key);
    };
  }, [at, close]);
  return present
    ? createPortal(
        <div
          ref={ref}
          className="section-menu floating-menu"
          aria-hidden={!at}
          onClick={(e) => {
            if ((e.target as Element).closest("button")) close();
          }}
        >
          {content.current}
        </div>,
        document.body,
      )
    : null;
}
