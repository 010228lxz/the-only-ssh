import { ArrowUp, Eye, EyeOff, FolderOpen, Link2, Monitor, RefreshCw, Server } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { useStore } from "../store";
import { errorMessage } from "../errors";
import { AppButton } from "./AppButton";
import { GlassSelect } from "./liquid-glass/glass-select";
import type { Pane } from "./useFilePane";

export function PaneToolbar({ pane, side, busy }: { pane: Pane; side: string; busy: boolean }) {
  const sessions = useStore((s) => s.sessions);
  const local = pane.source === null;
  const options = [
    { value: "local", label: "Local" },
    ...sessions
      .filter((s) => !s.local && s.connected)
      .map((s) => ({
        value: s.id,
        label:
          s.title +
          (sessions.filter((t) => t.connected && t.title === s.title).length > 1 ? " · " + s.id.slice(0, 6) : ""),
      })),
  ];
  const [draft, setDraft] = useState<string>();
  const parent = pane.listing?.parent;
  const pick = async () => {
    try {
      const path = await open({ directory: true, title: "Choose local folder" });
      if (typeof path === "string") void pane.load(path);
    } catch (e) {
      useStore.getState().showToast(errorMessage(e));
    }
  };
  return (
    <header className="pane-toolbar">
      <div>
        {local ? <Monitor size={17} /> : <Server size={17} />}
        <GlassSelect
          label={side + " source"}
          hideLabel
          options={options}
          className="glass-ui compact-select"
          placeholder="Disconnected"
          value={pane.connected ? (pane.source ?? "local") : null}
          disabled={busy}
          onValueChange={(v) => {
            if (v) {
              setDraft(undefined);
              pane.change(v === "local" ? null : v);
            }
          }}
        />
        {local ? (
          <AppButton className="icon-btn" title="Choose local folder" onClick={pick}>
            <FolderOpen size={16} />
          </AppButton>
        ) : (
          <AppButton
            className="icon-btn"
            title="Follow Shell"
            aria-pressed={pane.follow}
            disabled={!pane.connected}
            onClick={pane.toggleFollow}
          >
            <Link2 size={16} />
          </AppButton>
        )}
        <AppButton
          className="icon-btn"
          title={pane.hidden ? "Hide hidden files" : "Show hidden files"}
          aria-pressed={pane.hidden}
          onClick={() => {
            pane.select([]);
            pane.showHidden(!pane.hidden);
          }}
        >
          {pane.hidden ? <EyeOff size={16} /> : <Eye size={16} />}
        </AppButton>
        <AppButton className="icon-btn" title="Refresh folder" disabled={!pane.connected} onClick={pane.refresh}>
          <RefreshCw size={15} />
        </AppButton>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (draft ?? pane.path) void pane.load(draft ?? pane.path);
          setDraft(undefined);
          e.currentTarget.querySelector("input")?.blur();
        }}
      >
        <AppButton
          className="icon-btn"
          type="button"
          title="Parent folder"
          disabled={!parent || !pane.connected}
          onClick={() => parent && pane.load(parent)}
        >
          <ArrowUp size={16} />
        </AppButton>
        <input
          aria-label={side + " folder"}
          title={pane.path}
          value={draft ?? pane.path}
          spellCheck={false}
          disabled={!pane.connected}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setDraft(undefined)}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.blur();
          }}
        />
      </form>
    </header>
  );
}
