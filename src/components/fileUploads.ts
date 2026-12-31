import { useStore } from "../store";
import { baseName, joinRemote } from "../util";
import { errorMessage } from "../errors";
import type { ConflictPolicy } from "../types";
import type { Ask } from "./ConflictDialog";
import { directTransfer } from "../transferRecovery";
import * as api from "../api";

/**
 * Uploads local files/folders into `dir`. Destinations that already exist are looked up first
 * and the user decides whether to overwrite (or merge into) them.
 */
export async function startUploads(sid: string, dir: string, paths: string[], ask: Ask) {
  const toast = useStore.getState().showToast;
  const targets = paths.map((p) => ({ local: p, remote: joinRemote(dir, baseName(p)) }));
  let policy: ConflictPolicy = "fail";
  const existing = new Set<string>();
  try {
    const stats = await api.sftpStat(
      sid,
      targets.map((t) => t.remote),
    );
    targets.forEach((t, i) => {
      if (stats[i]) existing.add(t.remote);
    });
    const clashes = targets.map((t, i) => ({ name: baseName(t.remote), stat: stats[i] })).filter((c) => c.stat);
    if (clashes.length > 0) {
      const folders = clashes.some((c) => c.stat!.is_dir);
      const names = clashes.map((c) => c.name);
      const choice = await ask({
        title: clashes.length === 1 ? `"${names[0]}" already exists` : `${clashes.length} items already exist`,
        message: folders
          ? "These items already exist on the server. Folders are merged: files with the same name are overwritten or skipped."
          : "These files already exist on the server. Overwriting replaces them only after the new upload is complete.",
        names,
        overwriteLabel: folders ? "Merge and overwrite" : "Overwrite",
        destructive: true,
        skipLabel: folders ? "Merge, keep existing" : "Skip existing",
        allowSkip: clashes.length > 1 || folders,
      });
      if (choice === "cancel") return;
      policy = choice;
    }
  } catch (e) {
    toast(errorMessage(e));
    return;
  }
  for (const t of targets) {
    directTransfer("upload", sid, t.local, t.remote, existing.has(t.remote) ? policy : "fail")
      .catch((err) => toast(errorMessage(err)));
  }
}
