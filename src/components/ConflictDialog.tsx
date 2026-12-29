import { AppButton } from "./AppButton";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type ConflictChoice = "overwrite" | "skip" | "cancel";

export interface ConflictPrompt {
  title: string;
  message: string;
  names: string[];
  overwriteLabel?: string;
  skipLabel?: string;
  destructive: boolean;
  allowSkip: boolean;
  resolve: (choice: ConflictChoice) => void;
}

export type Ask = (p: Omit<ConflictPrompt, "resolve">) => Promise<ConflictChoice>;

// Preflight and background conflicts can arrive together, including from different tabs.
export function useConflictQueue() {
  const [queue, setQueue] = useState<ConflictPrompt[]>([]);
  const ask = useCallback<Ask>((p) => new Promise((resolve) => {
    const prompt: ConflictPrompt = {
      ...p,
      resolve(choice) {
        setQueue((items) => items.filter((item) => item !== prompt));
        resolve(choice);
      },
    };
    setQueue((items) => [...items, prompt]);
  }), []);
  return { ask, prompt: queue[0] };
}

/** Asks what to do when a transfer destination already exists. Cancelling is the default. */
export default function ConflictDialog({ prompt }: { prompt: ConflictPrompt }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") prompt.resolve("cancel");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prompt]);

  const shown = prompt.names.slice(0, 5);
  const more = prompt.names.length - shown.length;

  return createPortal(
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && prompt.resolve("cancel")}>
      <div className="modal confirm-modal">
        <div className="modal-title">{prompt.title}</div>
        <div className="modal-sub">{prompt.message}</div>
        <ul className="conflict-list">
          {shown.map((n, i) => (
            <li key={i} title={n}>{n}</li>
          ))}
          {more > 0 && <li className="conflict-more">…and {more} more</li>}
        </ul>
        <div className="modal-btns">
          <AppButton className="btn-ghost" ref={cancel} onClick={() => prompt.resolve("cancel")}>Cancel</AppButton>
          {prompt.allowSkip && (
            <AppButton className="btn-ghost" onClick={() => prompt.resolve("skip")}>
              {prompt.skipLabel ?? "Skip existing"}
            </AppButton>
          )}
          <AppButton className={prompt.destructive ? "btn-primary danger" : "btn-primary"} onClick={() => prompt.resolve("overwrite")}>
            {prompt.overwriteLabel ?? "Overwrite"}
          </AppButton>
        </div>
      </div>
    </div>,
    document.body
  );
}
