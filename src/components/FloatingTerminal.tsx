import { AppButton } from "./AppButton";
import { useEffect } from "react";
import { PanelsTopLeft, Search } from "lucide-react";
import { useStore } from "../store";
import { startDetached, toMain } from "../floating";
import { actionFor } from "../shortcuts";
import TerminalArea from "./TerminalArea";
import { findTerminal } from "./Commands";
import "./floating.css";

export default function FloatingTerminal() {
  useEffect(startDetached, []);
  const toast = useStore(s => s.toast);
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
      <span className="dot on" />
      <strong>{session?.title ?? "Opening terminal…"}</strong>
      <AppButton title="Find in terminal" onClick={findTerminal} disabled={!session}><Search size={16}/></AppButton>
      <AppButton onClick={() => toMain({type:"dock"})}><PanelsTopLeft size={17}/> Return to main window</AppButton>
    </header>
    <TerminalArea />
    {toast && <div className="toast" role="status">{toast}</div>}
  </div>;
}
