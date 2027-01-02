import { ArrowUp, Ellipsis, Eye, FolderOpen, Link2, Monitor, RefreshCw, Server } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { useStore } from "../store";
import { errorMessage } from "../errors";
import { useDesktopMenu } from "./useDesktopMenu";
import {
  GlassMenu, GlassMenuCheckboxItem, GlassMenuContent, GlassMenuItem, GlassMenuTrigger,
} from "./liquid-glass/glass-menu";
import { AppButton } from "./AppButton";
import { GlassSelect } from "./liquid-glass/glass-select";
import { label } from "../paneFiles";
import type { Pane } from "./useFilePane";

export function PaneToolbar({ pane, side, busy }: { pane: Pane; side: string; busy: boolean }) {
  const sessions = useStore((s) => s.sessions);
  const { menuProps } = useDesktopMenu<"options" | null>(null);
  const local = pane.source === null;
  const options = [
    { value: "local", label: "Local" },
    ...sessions
      .filter((s) => !s.local && s.connected)
      .map((s) => ({
        value: s.id,
        label: label(s.id),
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
      <div className="pane-source">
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
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (draft ?? pane.path) void pane.load(draft ?? pane.path);
          setDraft(undefined);
          e.currentTarget.querySelector("input")?.blur();
        }}
      >
        <AppButton quiet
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
      <div className="pane-options glass-ui">
        <AppButton quiet className="icon-btn" title="Refresh folder" disabled={!pane.connected} onClick={pane.refresh}>
          <RefreshCw size={15} />
        </AppButton>
        <GlassMenu {...menuProps("options")}>
          <GlassMenuTrigger className="pane-more" aria-label={side + " pane options"}
            title={["Pane options", pane.hidden && "Hidden files shown", pane.follow && "Following shell"].filter(Boolean).join(" · ")}>
            {pane.follow && <Link2 />}
            {pane.hidden && <Eye />}
            <Ellipsis />
          </GlassMenuTrigger>
          <GlassMenuContent className="file-menu" aria-label={side + " pane options"} align="end">
            {local ? (
              <GlassMenuItem onSelect={pick}><FolderOpen /> Choose local folder…</GlassMenuItem>
            ) : (
              <GlassMenuCheckboxItem value="follow" checked={pane.follow} disabled={!pane.connected}
                onCheckedChange={pane.toggleFollow} closeOnSelect>
                <Link2 /> Follow Shell
              </GlassMenuCheckboxItem>
            )}
            <GlassMenuCheckboxItem value="hidden" checked={pane.hidden} closeOnSelect
              onCheckedChange={(shown) => { pane.select([]); pane.showHidden(shown); }}>
              <Eye /> Show hidden files
            </GlassMenuCheckboxItem>
          </GlassMenuContent>
        </GlassMenu>
      </div>
    </header>
  );
}
