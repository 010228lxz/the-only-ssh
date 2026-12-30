import { useEffect, useRef, useState } from "react";
import { terminals } from "../util";
import { useStore } from "../store";
import { useFileLibrary } from "../fileTools";
import type { SessionInfo } from "../types";
import { collect, type GitRead } from "../streams";
import { errorMessage } from "../errors";
import { AppButton } from "./AppButton";

type Change = { name: string; state: string };
type Repo = {
  root: string;
  branch: string;
  tracking: string;
  changes: Change[];
  log: string[];
  stash: string;
  remotes: string;
};
function parseStatus(text: string) {
  let branch = "",
    tracking = "",
    oid = "";
  const changes: Change[] = [];
  for (const field of text.split("\0")) {
    if (field.startsWith("# branch.head ")) branch = field.slice(14);
    else if (field.startsWith("# branch.oid ")) oid = field.slice(13);
    else if (field.startsWith("# branch.ab "))
      tracking = field.slice(12).replace(/^\+(\d+) -(\d+)$/, "↑ $1 ahead · ↓ $2 behind");
    else if (field.startsWith("? ")) changes.push({ name: field.slice(2), state: "??" });
    else if (field[0] === "1" || field[0] === "u") {
      const fields = field.split(" ");
      changes.push({ state: fields[1], name: fields.slice(field[0] === "u" ? 10 : 8).join(" ") });
    }
  }
  if (branch === "(detached)") branch += " " + oid.slice(0, 8);
  return { branch, tracking, changes, unborn: oid === "(initial)" };
}
async function read(sid: string, path: string, read: GitRead, signal: AbortSignal) {
  const r = await collect(sid, { kind: "git", path, ...read }, signal);
  if (r.truncated)
    throw new Error(
      "Output exceeded the inspector limit. Use a smaller repository or inspect this change in the terminal.",
    );
  if (r.status !== 0) {
    if (/dubious ownership/i.test(r.stderr))
      throw new Error(
        "Git refused this repository due to dubious ownership. Check the directory owner before trusting this repository.",
      );
    throw new Error(r.stderr || "Git could not read this repository");
  }
  return r.stdout;
}
export default function GitInspector({ session }: { session: SessionInfo }) {
  const sid = session.id;
  const bookmarks = useFileLibrary((s) => s.favorites[session.hostId]) ?? [];
  const folder = useStore((s) => s.files[sid]?.path);
  const [path, setPath] = useState(() => terminals.get(sid)?.cwd || folder || "");
  const [repo, setRepo] = useState<Repo>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [diff, setDiff] = useState("");
  const [selected, setSelected] = useState("");
  const pending = useRef<AbortController | null>(null);
  async function query(fn: (signal: AbortSignal) => Promise<void>) {
    pending.current?.abort();
    const c = new AbortController();
    pending.current = c;
    setError("");
    setLoading(true);
    setDiff("");
    try {
      await fn(c.signal);
    } catch (e) {
      if (!c.signal.aborted) setError(errorMessage(e));
    } finally {
      if (!c.signal.aborted) {
        setLoading(false);
        c.abort();
      }
    }
  }
  function inspect(dir: string) {
    setPath(dir);
    setRepo(undefined);
    setSelected("");
    if (!dir.startsWith("/")) {
      setError("Enter an absolute remote folder");
      return;
    }
    void query(async (signal) => {
      const root = (await read(sid, dir, { op: "root" }, signal)).replace(/\r?\n$/, "");
      const status = parseStatus(await read(sid, root, { op: "status" }, signal));
      // Leave the session's other channels available for tails and searches.
      const log = status.unborn ? "" : await read(sid, root, { op: "log" }, signal);
      const stash = await read(sid, root, { op: "stash" }, signal);
      const remotes = await read(sid, root, { op: "remotes" }, signal);
      if (!signal.aborted)
        setRepo({ ...status, root, log: log.trimEnd().split("\n").filter(Boolean), stash, remotes });
    });
  }
  useEffect(() => {
    if (path.startsWith("/")) inspect(path);
    return () => pending.current?.abort();
  }, []);
  function show(name: string, op: GitRead) {
    if (!repo) return;
    setSelected(name);
    void query(async (signal) => {
      const patch = await read(sid, repo.root, op, signal);
      if (!signal.aborted) setDiff(patch || "No patch available");
    });
  }
  const locations = [
    ...new Set([terminals.get(sid)?.cwd, folder, ...bookmarks].filter((p) => p?.startsWith("/"))),
  ];
  return (
    <div className="work-stack">
      <div className="work-line">
        <strong>{session.title} · Read only</strong>
        {locations.length > 0 && (
          <select aria-label="Repository locations" value="" onChange={(e) => inspect(e.target.value)}>
            <option value="" disabled>
              Shell, SFTP or bookmarks
            </option>
            {locations.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        )}
      </div>
      <form
        className="work-line"
        onSubmit={(e) => {
          e.preventDefault();
          inspect(path);
        }}
      >
        <input
          value={path}
          aria-label="Repository folder"
          onChange={(e) => setPath(e.target.value)}
          placeholder="Absolute repository folder"
        />
        <AppButton className="btn-primary" disabled={!path}>
          Inspect
        </AppButton>
      </form>
      {loading && <small>Reading Git data…</small>}
      {error && <p role="alert">{error}</p>}
      {repo && (
        <>
          <strong>
            {repo.branch} · {repo.root} {repo.tracking}
          </strong>
          <div className="git-columns">
            <aside className="work-stack">
              <strong>Changes · {repo.changes.length}</strong>
              {repo.changes.map(({ name, state }) => (
                <div key={name}>
                  <code>
                    {state} {name}
                  </code>
                  {state !== "??" && (
                    <div className="work-line">
                      {state[0] !== "." && (
                        <AppButton
                          className="btn-mini"
                          onClick={() => show("Staged · " + name, { op: "diff", file: name, staged: true })}
                        >
                          Staged
                        </AppButton>
                      )}
                      {state[1] !== "." && (
                        <AppButton
                          className="btn-mini"
                          onClick={() => show(name, { op: "diff", file: name, staged: false })}
                        >
                          Working tree
                        </AppButton>
                      )}
                    </div>
                  )}
                </div>
              ))}
              <strong>Recent commits</strong>
              {repo.log.map((line) => {
                const [hash, date, ...subject] = line.split("\t");
                return (
                  <button key={hash} onClick={() => show(hash.slice(0, 8), { op: "commit", hash })}>
                    <small>
                      {hash.slice(0, 8)} · {date}
                    </small>
                    {subject.join(" ")}
                  </button>
                );
              })}
              <strong>Stashes</strong>
              <small>{repo.stash || "None"}</small>
              <strong>Remotes</strong>
              <small>{repo.remotes || "None"}</small>
            </aside>
            <div>
              <strong>{selected || "Choose a tracked change or commit"}</strong>
              {diff && (
                <pre>
                  {diff.split("\n").map((line, i) => (
                    <span key={i} className={line.startsWith("+") ? "online" : line.startsWith("-") ? "hot" : ""}>
                      {line + "\n"}
                    </span>
                  ))}
                </pre>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
