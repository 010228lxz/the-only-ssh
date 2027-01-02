import { AppButton } from "./AppButton";
import { useEffect } from "react";
import { PanelsTopLeft, Search } from "lucide-react";
import { useStore } from "../store";
import { startDetached, toMain } from "../floating";
import { actionFor } from "../shortcuts";
import TerminalArea, { FindBar } from "./TerminalArea";
import { findTerminal } from "./Commands";
import "./floating.css";

export default function FloatingTerminal() {
  useEffect(startDetached, []);

  const finding = useStore(s => s.finding);
  const session = useStore(s => s.sessions.find(x => x.id === s.activeId));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = actionFor(e, "app");
      if (action === "find") findTerminal();
      else if (action === "fontIncrease") toMain({type:"font", delta:1});
      else if (action === "fontDecrease") toMain({type:"font", delta:-1});
      else if (action === "fontReset") toMain({type:"font", delta:0});
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return <div className="app floating-terminal">
    <header>
      <span className="dot on" title={session?.title} />
      <strong>{session?.title ?? "Opening terminal…"}</strong>
      {finding && session ? <FindBar key={session.id} sid={session.id} /> : (
        <AppButton title="Find in terminal" aria-label="Find in terminal" onClick={findTerminal} disabled={!session}>
          <Search size={17}/>
        </AppButton>
      )}
      <AppButton title="Return to main window" aria-label="Return to main window" onClick={() => toMain({type:"dock"})}>
        <PanelsTopLeft size={17}/><span>Return to main window</span>
      </AppButton>
    </header>
    <TerminalArea />

  </div>;
}
