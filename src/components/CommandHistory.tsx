import { useState } from "react";
import { useHistory, updateHistory, safeLine } from "../history";
import { terminals } from "../util";
import { useStore } from "../store";
import { useBroadcast } from "../broadcast";
import { insertInTerminal } from "../floating";
import type { SessionInfo } from "../types";
import { AppButton } from "./AppButton";

export default function CommandHistory({ session }: { session?: SessionInfo }) {
  const { entries, enabled, ignore } = useHistory();
  const { hosts, openTool, showToast } = useStore();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState(session ? "host" : "all");
  const [confirm, setConfirm] = useState(false);
  const host = session?.hostId;
  const cwd = session ? terminals.get(session.id)?.cwd : undefined;
  const live = useBroadcast((s) => s.live);
  const record = host && enabled.includes(host);
  const rows = entries.filter(
    (e) =>
      (scope === "all" || (e.host === host && (scope === "host" || e.cwd === cwd))) &&
      e.text.toLowerCase().includes(query.toLowerCase()),
  );
  function save(data: Parameters<typeof updateHistory>[0]) {
    if (!updateHistory(data)) showToast("Local storage unavailable. Changes could not be saved.");
  }
  return (
    <div className="work-stack">
      {host && (
        <label>
          <input
            type="checkbox"
            checked={!!record}
            onChange={(e) =>
              save({ enabled: e.target.checked ? [...enabled, host] : enabled.filter((x) => x !== host) })
            }
          />
          Save commands on this device for {session?.title}
        </label>
      )}
      <p>
        Stores up to 1,000 echoed command lines locally in plain text. Leading spaces and common secret patterns
        are skipped. Filters may miss sensitive data.
      </p>
      <input
        value={ignore}
        aria-label="Ignore phrases"
        placeholder="Additional phrases to ignore, separated by commas"
        onChange={(e) => save({ ignore: e.target.value })}
      />
      <div className="work-line">
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search command history"
          aria-label="Search command history"
        />
        <select
          value={scope}
          aria-label="History scope"
          onChange={(e) => {
            setScope(e.target.value);
            setConfirm(false);
          }}
        >
          {session && <option value="host">This host</option>}
          {cwd && <option value="folder">Current folder</option>}
          <option value="all">All hosts</option>
        </select>
      </div>
      {live && <p role="alert">Turn off live broadcast to insert a command.</p>}
      {!rows.length && <small>No matching commands</small>}
      {rows.map((e) => (
        <article key={e.id} className="work-line">
          <div>
            <code>{e.text}</code>
            <small>
              {e.host === "@local" ? "Local" : hosts.find((h) => h.id === e.host)?.name || "Removed host"} ·{" "}
              {e.cwd} · {new Date(e.time).toLocaleString()} · {e.count}×{" "}
              {e.exit !== undefined && "· Exit " + e.exit}
            </small>
          </div>
          <AppButton
            className="btn-mini"
            disabled={live || !session || !safeLine(e.text)}
            onClick={() => {
              if (session && !useBroadcast.getState().live) {
                openTool(null);
                insertInTerminal(session.id, e.text);
              }
            }}
          >
            Insert
          </AppButton>
        </article>
      ))}
      <div className="work-line">
        {confirm && (
          <AppButton className="btn-mini" onClick={() => setConfirm(false)}>
            Cancel
          </AppButton>
        )}
        <AppButton
          className="btn-ghost"
          disabled={!entries.length}
          onClick={() => {
            if (!confirm) return setConfirm(true);
            save({
              entries:
                scope === "all"
                  ? []
                  : entries.filter((e) => e.host !== host || (scope === "folder" && e.cwd !== cwd)),
            });
            setConfirm(false);
          }}
        >
          {(confirm ? "Confirm clear " : "Clear ") +
            (scope === "all" ? "all history" : scope === "host" ? "host history" : "folder history")}
        </AppButton>
      </div>
    </div>
  );
}
