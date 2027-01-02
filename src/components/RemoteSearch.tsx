import { FormSelect } from "./FormSelect";
import { useEffect, useRef, useState } from "react";
import { Search, X, Folder, FileText, Square } from "lucide-react";
import { useStore } from "../store";
import { useFileLibrary } from "../fileTools";
import { stream, type Hit } from "../streams";
import { parentDir } from "../util";
import { AppButton } from "./AppButton";
import "./remoteTools.css";

export default function RemoteSearch({sid, query = ""}: {sid:string; query?:string}) {
  const session = useStore(s => s.sessions.find(x => x.id === sid));
  const [root] = useState(() => useStore.getState().files[sid]?.path ?? "");
  const favorites = useFileLibrary(s => s.favorites[session?.hostId ?? ""]);
  const [path, setPath] = useState(root);
  const [content, setContent] = useState(false);
  const [pattern, setPattern] = useState(query);
  const [regex, setRegex] = useState(false);
  const [sensitive, setSensitive] = useState(false);
  const [filters, setFilters] = useState(false);
  const [include, setInclude] = useState("");
  const [exclude, setExclude] = useState("");
  const filterCount = [include, exclude, regex, sensitive].filter(Boolean).length;
  const [hits, setHits] = useState<Hit[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const cancel = useRef<(() => void) | undefined>(undefined);
  const running = status === "Searching…";
  const close = () => useStore.getState().openTool(null);

  useEffect(() => {
    if (!session?.connected) {
      cancel.current?.();
      setStatus("");
      setError("The SSH session ended. Reopen search after connecting.");
    }
    return () => cancel.current?.();
  }, [session?.connected]);

  function search() {
    if (!pattern || !session?.connected) return;
    cancel.current?.();
    setError("");
    setHits([]);
    setStatus("Searching…");
    const query = !content && !regex && !/[*?\[]/.test(pattern) ? "*" + pattern + "*" : pattern;
    cancel.current = stream(sid, { kind: "search", path, query, content, regex, sensitive, include, exclude }, p => {
      if (p.rows) setHits(prev => prev.concat(p.rows!).slice(0,1000));
      if (p.done) {
        setStatus(p.limited ? "Result limit reached" : p.error ? "Incomplete" : "Finished");
        setError(p.error ?? "");
      }
    });
  }

  async function reveal(hit: Hit) {
    const state = useStore.getState();
    if (!session?.connected || state.sessions.find(s => s.id === sid)?.editing)
      return setError("Save or close your open editor first.");
    cancel.current?.();
    close();
    state.setActive(sid);
    state.setFilesMode("tab");
    const dir = parentDir(hit.path);
    await state.listFiles(sid, dir);
    const current = useStore.getState();
    if (current.activeId !== sid || current.files[sid]?.path !== dir) return;
    if (!current.files[sid].entries.some(f => f.path === hit.path))
      return current.showToast("The item is no longer in this folder.");
    useStore.setState({ reveal: hit.path });
  }

  return <section className="modal remote-search" role="dialog" aria-label="Search remote files">
    <header><Search size={19}/><h2>Search remote files</h2>
      <span>{session?.title}</span><AppButton className="icon-btn" title="Close remote search" onClick={close}><X size={17}/></AppButton>
    </header>
    <form onSubmit={e => { e.preventDefault(); search(); }}>
      <div className="remote-query">
        <FormSelect label="Search by" hideLabel className="search-by" value={content ? "content" : "name"}
          options={[{value:"name",label:"Name"},{value:"content",label:"Content"}]}
          onChange={value => setContent(value === "content")}/>
        <input autoFocus aria-label="Remote pattern" placeholder={regex ? "Regular expression" : content ? "Text to find" : "Filename or glob, e.g. *.log"}
          value={pattern} onChange={e => setPattern(e.target.value)} maxLength={1024} />
        {running ? <AppButton key="stop" className="btn-ghost" type="button" onClick={() => { cancel.current?.(); setStatus("Stopped"); }}>
          <Square size={12}/> Stop</AppButton> :
          <AppButton key="search" type="submit" className="btn-primary" disabled={!pattern || !session?.connected}>Search</AppButton>}
      </div>
      <div className="remote-query"><Folder size={15}/> In
        <FormSelect label="Search folder" hideLabel value={path} onChange={setPath}
          options={[...new Set([root,...favorites ?? []])].map(dir => ({value:dir,label:dir}))}/>
        <AppButton quiet type="button" className="btn-mini" aria-expanded={filters}
          onClick={() => setFilters(!filters)}>
          Filters{filterCount ? " · " + filterCount : ""} {filters ? "⌃" : "⌄"}
        </AppButton>
      </div>
      {filters && <div className="remote-query filters">
        <label className="tool-field">Include<input aria-label="Include glob" placeholder="Include *.log" value={include} onChange={e => setInclude(e.target.value)}/></label>
        <label className="tool-field">Exclude<input aria-label="Exclude glob" placeholder="Exclude node_modules" value={exclude} onChange={e => setExclude(e.target.value)}/></label>
        <label><input type="checkbox" checked={regex} onChange={e => setRegex(e.target.checked)}/> Regex</label>
        <label><input type="checkbox" checked={sensitive} onChange={e => setSensitive(e.target.checked)}/> Match case</label>
      </div>}
    </form>
    <small role="status">{status ? hits.length + (hits.length === 1 ? " match · " : " matches · ") + status : "Recursive search · skips .git · up to 1,000 results in 30 seconds"}</small>
    {error && <div role="alert">{error}</div>}
    {!!hits.length && <div className="remote-hits">{hits.map((h,i) =>
      <button key={i} disabled={!session?.connected} onClick={() => void reveal(h)}>
        <FileText size={16}/><span>{h.path}{h.line && " · line " + h.line}{h.text && <code>{h.text}</code>}</span>
      </button>)}</div>}
  </section>;
}
