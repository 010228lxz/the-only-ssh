import { AppButton } from "./AppButton";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import * as api from "../api";
import { errorMessage } from "../errors";
import { useStore } from "../store";
import { baseName } from "../util";
import type { RawSshConfig } from "../types";

function notesFor(r: RawSshConfig): string[] {
  const notes: string[] = [];
  if (r.encoding.startsWith("utf-16")) {
    notes.push(`This file is encoded as ${r.encoding.toUpperCase()}. It is saved as UTF-8, which is what OpenSSH expects.`);
  }
  if (r.encoding === "utf-8-bom") {
    notes.push("The file starts with a byte-order mark; it is removed when you save.");
  }
  if (r.lossy) {
    notes.push("Some bytes in this file are not valid text and were shown as replacement characters. Saving keeps the replacement characters.");
  }
  return notes;
}

export default function SshConfigEditor({ onClose }: { onClose: () => void }) {
  const [path, setPath] = useState("");
  const [text, setText] = useState("");
  const [notes, setNotes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const showToast = useStore((s) => s.showToast);

  useEffect(() => {
    api
      .readSshConfigRaw()
      .then((r) => {
        setPath(r.path);
        setText(r.content);
        setNotes(notesFor(r));
        setLoading(false);
      })
      .catch((e) => {
        showToast(errorMessage(e));
        onClose();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = async () => {
    setSaving(true);
    try {
      const backup = await api.writeSshConfigRaw(text);
      showToast(backup ? `SSH config saved. The previous version was backed up as ${baseName(backup)}` : "SSH config saved");
      onClose();
    } catch (e) {
      showToast(errorMessage(e));
    }
    setSaving(false);
  };

  return createPortal(
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal cfg-modal">
        <div className="modal-title">Edit SSH config</div>
        <div className="cfg-path mono">{loading ? "Reading…" : path}</div>
        {notes.map((n) => (
          <div className="cfg-note" key={n}>{n}</div>
        ))}
        <textarea
          className="cfg-text mono"
          spellCheck={false}
          value={text}
          disabled={loading}
          onChange={(e) => setText(e.target.value)}
          placeholder={"Host myserver\n  HostName 1.2.3.4\n  User root\n  Port 22"}
        />
        <div className="cfg-foot">
          <span className="cfg-tip">Saving overwrites the file (the previous version is backed up next to it); new connections read the latest content</span>
          <AppButton className="btn-mini" onClick={onClose}>Cancel</AppButton>
          <AppButton className="btn-mini primary" disabled={loading || saving} onClick={save}>
            {saving ? "Saving…" : "Save"}
          </AppButton>
        </div>
      </div>
    </div>,
    document.body
  );
}
