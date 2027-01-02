import { flushSync } from "react-dom";
import { sweepPage } from "./liquid-glass/glass-sweep";
import type { ConnectionLaunch } from "../store";

// Ocean, from the Sweep demo. Only start a turn once SSH has returned a
// session. While we wait for credentials or trust, the sheet stays usable.
const ocean = ["#18c8ff", "#2f6bff", "#5b3dff", "#19e0c4"];
// Settle lingering particles promptly so the next connection can also sweep.
const timing = { wave: {
  anticipation: .12, travel: 1.9, rimFade: 1.55,
  hairlineLinger: .28, hairlineFade: 1.48, particleLife: 1.48,
} };

export const rowLaunch: ConnectionLaunch = { fromRow: true, reveal: revealConnection };

export function revealConnection(publish: () => void): Promise<void> {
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
      if (sweepPage({
        from: "top", at: { x: window.innerWidth / 2, y: 0 },
        colors: ocean, tune: timing, work: Promise.resolve(), change,
      })) return;
    } catch {
      // An unavailable graphics context must not turn a successful SSH
      // connection into an error.
    }
    change();
  });
}
