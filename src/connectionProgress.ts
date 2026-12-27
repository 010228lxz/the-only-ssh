// A restored layout shares one completion signal across all of its panes.
// SSH starts on click. Only presentation waits for the slide to finish.
export function createProgress() {
  const started = performance.now();
  let complete!: () => void;
  const connected = new Promise<void>(resolve => { complete = resolve; });
  return {
    connected,
    async finish(current: () => boolean, fromHome: boolean) {
      const elapsed = performance.now() - started;
      // Avoid adding an interstitial to quick splits and reconnects.
      if (!fromHome && elapsed < 400) return;
      await hold(780 - elapsed);
      if (!current()) return;
      complete();
      await hold(fromHome ? 600 : 440);
    },
  };
}

function hold(ms: number) {
  if (ms <= 0 || document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", finish);
      resolve();
    };
    const timer = window.setTimeout(finish, ms);
    document.addEventListener("visibilitychange", finish);
  });
}
