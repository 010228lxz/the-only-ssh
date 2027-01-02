import { highlighted, useMatches, useOutputRules } from "../outputRules";
import { useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDownToLine, Pause, Play } from "lucide-react";
import type { FileEntry } from "../types";
import { stream } from "../streams";
import { useStore } from "../store";
import { AppButton } from "./AppButton";
import "./remoteTools.css";

type Row = { id:number; source:string; text:string };
const height = 22;

function details(text:string) {
  const timestamp = text.match(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?/)?.[0];
  const date = timestamp && new Date(timestamp);
  const local = date && Number.isFinite(date.valueOf()) ? date.toLocaleString() + "\n" : "";
  try { return local + JSON.stringify(JSON.parse(text), null, 2); }
  catch { return local + text; }
}

function level(text:string) {
  if (/\b(error|fatal|critical|panic|failed)\b/i.test(text)) return "error";
  if (/\bwarn(ing)?\b/i.test(text)) return "warn";
  if (/\binfo\b/i.test(text)) return "info";
  return "";
}

function useFiltered(rows:Row[],include:string,exclude:string) {
  const [filtered,setFiltered] = useState<Row[]>([]);
  const [error,setError] = useState("");
  const latest = useRef(rows);
  latest.current = rows;
  useEffect(() => {
    setError("");
    setFiltered([]);
    if (!include && !exclude) return;
    const worker = new Worker(new URL("../tailFilter.worker.ts",import.meta.url), {type:"module"});
    let snapshot:Row[] | undefined;
    let timeout:number;
    let busy = false;
    const run = () => {
      if (busy || snapshot === latest.current) return;
      busy = true;
      snapshot = latest.current;
      worker.postMessage({include,exclude,lines:snapshot.map(row => row.text)});
      timeout = window.setTimeout(() => {
        worker.terminate();
        setError("Filter timed out. Simplify the expression.");
      }, 1000);
    };
    worker.onmessage = ({data}) => {
      clearTimeout(timeout);
      setError(data.error ?? "");
      setFiltered(data.indices?.map((i:number) => snapshot![i]) ?? []);
      busy = false;
    };
    run();
    const timer = window.setInterval(run,150);
    return () => { clearInterval(timer); clearTimeout(timeout); worker.terminate(); };
  },[include,exclude]);
  return {visible:include || exclude ? filtered : rows, error};
}

export default function LiveTail({sid,files,shown,stop,fallback}: {
  sid:string; files:FileEntry[]; shown:boolean; stop:()=>void; fallback:()=>void;
}) {
  const connected = useStore(s=>s.sessions.find(x=>x.id===sid)?.connected);
  const [sudo,setSudo] = useState(false);
  const [paused,setPaused] = useState(false);
  const [unseen,setUnseen] = useState(0);
  const [retry,setRetry] = useState(0);
  const [issues,setIssues] = useState<Record<string,string>>({});
  const [rows,setRows] = useState<Row[]>([]);
  const [follow,setFollow] = useState(true);
  const [filters, setFilters] = useState(false);
  const [include,setInclude] = useState("");
  const [exclude,setExclude] = useState("");
  const [detail,setDetail] = useState<Row>();
  const [offset,setOffset] = useState(0);
  const [count,setCount] = useState(50);
  const output = useRef<HTMLDivElement>(null);
  const pause = useRef(false);
  const latest = useRef<Row[]>([]);
  const {visible,error} = useFiltered(rows,include,exclude);
  const rules = useOutputRules(sid);
  const lines = useMemo(() => visible.slice(offset, offset + count).map(r => r.text), [visible, offset, count]);
  const hits = useMatches(rules, lines, useStore.getState().showToast);
  const paths = JSON.stringify(files.map(f=>f.path));
  useEffect(() => {
    if (!shown || !connected) return;
    let id = 0, size = 0, dirty = 0;
    const buffer:Row[] = [];
    setIssues({});
    setRows([]);
    setDetail(undefined);
    latest.current = [];
    pause.current = false;
    setPaused(false);
    setUnseen(0);
    setFollow(true);
    const cancels = files.map(file => stream(sid, {kind:"tail",path:file.path,sudo}, packet => {
      if (packet.done && !sudo && files.length === 1 && id === 0) return fallback();
      if (packet.done || packet.warning) {
        setIssues(old => ({...old,[file.name]:packet.error || packet.warning || "Stream ended"}));
      }
      if (!packet.rows?.length) return;
      setIssues(old => {
        if (!old[file.name]) return old;
        const copy = {...old}; delete copy[file.name]; return copy;
      });
      for (const {text} of packet.rows) {
        buffer.push({id:++id,text,source:file.name});
        size += text.length;
        dirty++;
      }
      let drop = 0;
      while (buffer.length - drop > 50000 || size > 4 * 1024 * 1024) size -= buffer[drop++].text.length;
      if (drop) buffer.splice(0,drop);
    }));
    const timer = window.setInterval(() => {
      if (!dirty) return;
      const added = dirty;
      dirty = 0;
      latest.current = buffer.slice();
      if (pause.current) setUnseen(n=>n+added);
      else setRows(latest.current);
    },100);
    return () => { clearInterval(timer); cancels.forEach(cancel=>cancel()); };
  },[sid,paths,shown,connected,sudo,retry]);

  useLayoutEffect(() => {
    const el = output.current!;
    const ro = new ResizeObserver(() => setCount(Math.ceil(el.clientHeight / height)+10));
    ro.observe(el);
    return () => ro.disconnect();
  },[]);
  useLayoutEffect(() => {
    const el = output.current!;
    if (follow) el.scrollTop = el.scrollHeight;
    setOffset(Math.max(0,Math.floor(el.scrollTop / height)-5));
  },[visible,follow,count,detail]);
  const issue = Object.entries(issues).map(([f,msg])=>f+" · "+msg).join(" · ");

  return <>
    <div className="tail-tools">
      <AppButton className="btn-mini" title={paused ? "Resume tail" : "Pause tail"} onClick={()=>{
        pause.current = !paused;
        if (paused) { setRows(latest.current); setUnseen(0); setFollow(true); }
        setPaused(!paused);
      }}>{paused ? <Play size={14}/> : <Pause size={14}/>} {paused && unseen > 0 && "+"+unseen}</AppButton>
      <AppButton className="btn-mini" title="Follow output" aria-pressed={follow} onClick={()=>setFollow(!follow)}><ArrowDownToLine size={14}/></AppButton>
      <AppButton quiet className="btn-mini" aria-expanded={filters} onClick={() => setFilters(!filters)}>
        Filters{include || exclude ? " · " + [include, exclude].filter(Boolean).length : ""} {filters ? "⌃" : "⌄"}
      </AppButton>
      <label title="Use non-interactive sudo"><input type="checkbox" checked={sudo} onChange={e=>setSudo(e.target.checked)}/> sudo</label>
    </div>
    {filters && <div className="tail-tools tail-filters">
      <input aria-label="Include regex" placeholder="Include regex" value={include} onChange={e=>setInclude(e.target.value)}/>
      <input aria-label="Exclude regex" placeholder="Exclude regex" value={exclude} onChange={e=>setExclude(e.target.value)}/>
    </div>}
    {(issue || error) && <div className="inspect-error" role="alert">{error || issue}
      {issue && <AppButton className="btn-mini" onClick={()=>setRetry(n=>n+1)}>Retry</AppButton>}</div>}
    <div ref={output} className="tail-output" onScroll={e=>{
      const el = e.currentTarget;
      setOffset(Math.max(0,Math.floor(el.scrollTop / height)-5));
      if (el.scrollHeight-el.clientHeight-el.scrollTop > 4) setFollow(false);
    }}>
      <div style={{height:visible.length*height,paddingTop:offset*height}}>
        {visible.slice(offset,offset+count).map((row,i)=><div key={row.id} className="tail-line" data-level={level(row.text)}
          title="Click for local time and formatted JSON" onClick={()=>{ if (!window.getSelection()?.toString()) setDetail(detail===row ? undefined : row); }}>
          {files.length>1 && <b>{row.source} │ </b>}{highlighted(row.text, rules, hits[i])}
        </div>)}
      </div>
    </div>
    {detail && <pre className="tail-detail" onClick={()=>setDetail(undefined)}>{details(detail.text)}</pre>}
    <footer className="tail-status" data-stream={!connected || issue ? "issue" : paused ? "paused" : "live"}><span>{!connected ? "Disconnected" : paused ? "Paused" : issue ? "Check stream" : "Live"} · {visible.length} lines</span>
      <AppButton className="btn-mini" onClick={stop}>Stop Tail</AppButton></footer>
  </>;
}
