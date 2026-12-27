import { flushSync } from "react-dom";
import { sweepFrom, sweepPage } from "./liquid-glass/glass-sweep";
import type { ConnectionLaunch } from "../store";

// Ocean, from the Sweep demo. Only start a turn once SSH has returned a
// session. While we wait for credentials or trust, the sheet stays usable.
const ocean = ["#18c8ff", "#2f6bff", "#5b3dff", "#19e0c4"];
// A lingering particle keeps the kit busy even after the terminal is visible.
// Settle the ring promptly so the next host can have its own reveal.
const ring = { wave: {
  anticipation: .12, travel: 1.9, rimFade: 1.55,
  hairlineLinger: .28, hairlineFade: 1.48, particleLife: 1.48,
} };

// The original row can be gone by the time the last pane connects.
export function connectionFrom(button: HTMLButtonElement): ConnectionLaunch {
  const { x, y, width, height } = button.getBoundingClientRect();
  return { origin: { x: x + width / 2, y: y + height / 2 }, reveal: revealConnection };
}

export function revealConnection(publish: () => void, at?: { x: number; y: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    let finished = false;
    const change = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", change);
      try {
        flushSync(publish);
        resolve();
      } catch (error) {
        reject(error);
      }
    };
    // Never leave an open session waiting on a suspended animation frame.
    const timer = window.setTimeout(change, 3000);
    document.addEventListener("visibilitychange", change);
    try {
      const button = document.querySelector("[data-connect-trigger]");
      const origin = at ? { from: "center" as const, at, tune: ring }
        : button ? sweepFrom(button, "top") : { from: "top" as const, at: { x: innerWidth / 2, y: 0 } };
      if (sweepPage({ ...origin, colors: ocean, work: Promise.resolve(), change })) return;
    } catch {
      // An unavailable graphics context must not turn a successful SSH
      // connection into an error.
    }
    change();
  });
}
