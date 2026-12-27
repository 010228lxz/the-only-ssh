import { AppButton } from "./AppButton";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileClock, Trash2 } from "lucide-react";
import { draftAddress, removeDraft, useDrafts, type LocalDraft } from "../drafts";
import { useStore } from "../store";
import type { Ask } from "./ConflictDialog";
import Popover, { below, type Anchor } from "./Popover";
import "./drafts.css";

type Props = { scope: string; visible: boolean; ask: Ask; recover: (draft: LocalDraft) => void };

function deleteSavedCopy(item: LocalDraft) {
  const { open, items } = useDrafts.getState();
  if (open[item.id] || !items.includes(item)) return;
  try {
    removeDraft(item.id);
  } catch {
    useStore.getState().showToast("Could not delete the local draft.");
  }
}

export function SavedDrafts() {
  const { items, open } = useDrafts();
  const [selected, setSelected] = useState("");
  const [confirm, setConfirm] = useState<LocalDraft>();
  const copyField = useRef<HTMLTextAreaElement>(null);
  if (!items.length) return null;

  async function copy(item: LocalDraft) {
    try {
      await navigator.clipboard.writeText(item.text);
      useStore.getState().showToast("Draft copied");
    } catch {
      copyField.current?.focus();
      copyField.current?.select();
      useStore.getState().showToast("Use Copy to copy the selected draft.");
    }
  }

  return <section className="saved-drafts" aria-label="Saved local drafts">
    <h3>Local drafts · {items.length}</h3>
    <p>These drafts are stored in plain text on this device. You can read or copy them offline.</p>
    {items.map(item => {
      const shown = selected === item.id;
      const active = !!open[item.id];
      return <div key={item.id} className="saved-draft">
        <div className="draft-actions">
          <AppButton quiet className="draft-details" aria-expanded={shown} aria-label={"View draft " + item.file.path}
            onClick={() => { setSelected(shown ? "" : item.id); setConfirm(undefined); }}>
            {shown ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            <span>{item.file.path}
              <small>{draftAddress(item.scope)} · {new Date(item.updatedAt).toLocaleString()}
                {active && " · Open in an editor"}</small>
            </span>
          </AppButton>
          <AppButton quiet className="icon-btn" title="Delete draft" aria-label={"Delete draft " + item.file.path}
            disabled={active || confirm === item} onClick={() => setConfirm(item)}><Trash2 size={16} /></AppButton>
        </div>
        {confirm === item && !active && <div className="draft-actions draft-confirm" onKeyDown={e => {
          if (e.key === "Escape") { e.stopPropagation(); setConfirm(undefined); }
        }}>
          <span>Delete this local copy permanently?</span>
          <AppButton className="btn-mini" autoFocus onClick={() => setConfirm(undefined)}>Cancel</AppButton>
          <AppButton className="btn-mini danger" onClick={() => {
            setConfirm(undefined);
            deleteSavedCopy(item);
          }}>Delete draft</AppButton>
        </div>}
        {shown && <div className="draft-view">
          <textarea ref={copyField} readOnly spellCheck={false} aria-label="Saved draft text" value={item.text} />
          <AppButton className="btn-mini" onClick={() => void copy(item)}>Copy draft</AppButton>
        </div>}
      </div>;
    })}
  </section>;
}

export default function DraftMenu({ scope, visible, ask, recover }: Props) {
  const [menu, setMenu] = useState<Anchor | null>(null);
  const { items, open } = useDrafts();
  const drafts = items.filter(item => item.scope === scope);
  useEffect(() => {
    if (!visible || !drafts.length) setMenu(null);
  }, [visible, drafts.length]);
  if (!drafts.length) return null;

  async function discard(item: LocalDraft) {
    const result = await ask({
      title: "Delete local draft?",
      message: "Only the copy on this device will be removed.",
      names: [item.file.path],
      overwriteLabel: "Delete draft",
      allowSkip: false,
    });
    if (result === "overwrite") deleteSavedCopy(item);
  }
  return <>
    <AppButton className="icon-btn draft-list-button" title="Local drafts" aria-label="Local drafts"
      aria-expanded={!!menu} onClick={e => setMenu(below(e.currentTarget))}>
      <FileClock size={17} />
    </AppButton>
    <Popover at={menu} close={() => setMenu(null)}>
      <div className="draft-list">
        <h3>Local drafts</h3>
        {drafts.map(item => <div key={item.id}>
          <AppButton disabled={!!open[item.id]} onClick={() => recover(item)}
            aria-label={"Recover " + item.file.path} title={item.file.path}>
            <span>{item.file.path}</span>
            <small>{open[item.id] ? "Open in an editor" : new Date(item.updatedAt).toLocaleString()}</small>
          </AppButton>
          <AppButton disabled={!!open[item.id]} onClick={() => void discard(item)}
            aria-label={"Delete draft " + item.file.path} title="Delete draft"><Trash2 /></AppButton>
        </div>)}
      </div>
    </Popover>
  </>;
}
