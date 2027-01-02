import { FormSelect } from "./FormSelect";
import { useEffect, useRef, useState } from "react";
import { sftpList } from "../api";
import { fileAction } from "../fileTools";
import { errorMessage } from "../errors";
import { fmtPerm, fmtTime, fmtSize } from "../util";
import type { FileEntry } from "../types";
import type { Ask } from "./ConflictDialog";
import { AppButton } from "./AppButton";

type Accounts = { users:[string,number][]; groups:[string,number][] };
type Props = { files:FileEntry[]; sid:string; ask:Ask; close:()=>void; refresh:()=>void;
  saving:boolean; setSaving:(value:boolean)=>void };

const octal = (mode:number) => (mode & 0o7777).toString(8).padStart(3,"0");
const bits = ["Read","Write","Execute"];
const special = ["Setuid","Setgid","Sticky"];

export default function Permissions({files,sid,ask,close,refresh,saving,setSaving}:Props) {
  const first = files[0];
  const [mask,setMask] = useState(0);
  const [value,setValue] = useState(first.perm & 0o7777);
  const [typed,setTyped] = useState<string>();
  const [uid,setUid] = useState<string>();
  const [gid,setGid] = useState<string>();
  const [accounts,setAccounts] = useState<Accounts>();
  const [scope,setScope] = useState("selection");
  const [status,setStatus] = useState("");
  const [error,setError] = useState("");
  const abort = useRef(false);
  const recursive = scope !== "selection";
  const applyMode = (f:FileEntry) => ((f.perm & ~mask) | (value & mask)) & 0o7777;
  const mixed = files.reduce((m,f)=>m | (first.perm ^ f.perm),0) & 0o7777 & ~mask;
  const blocked = files.some(f => f.is_symlink);
  const same = (field:"uid"|"gid") => files.every(f=>f[field]===first[field]) ? String(first[field]) : "";
  useEffect(() => {
    let alive = true;
    abort.current = false;
    if (!blocked) void fileAction<Accounts>(sid,{kind:"accounts"}).then(data=>{
      if (alive) setAccounts(data);
    }).catch(()=>{ /* Numeric IDs stay available. */ });
    return () => {alive=false; abort.current=true;};
  },[sid,blocked]);

  function bit(flag:number,label:string) {
    return <input key={flag} type="checkbox" aria-label={label}
      ref={node=>{ if (node) node.indeterminate = !!(mixed & flag); }}
      checked={!!(value & flag)} onChange={e=>{
        setTyped(undefined);
        setMask(mask|flag);
        setValue(e.target.checked ? value|flag : value & ~flag);
      }}/>;
  }

  async function apply() {
    if (saving || blocked) return;
    abort.current = false;
    setSaving(true);
    setError("");
    const targets:FileEntry[] = [];
    let skipped = 0, changed = 0;
    try {
      const pending = [...files];
      let count = 0;
      while (pending.length && !abort.current) {
        const f = pending.pop()!;
        if (++count > 10000) throw new Error("Choose a smaller tree (10,000 item limit).");
        const kind = f.perm & 0o170000;
        if (f.is_symlink || (kind && kind !== 0o100000 && kind !== 0o040000)) { skipped++; continue; }
        if (recursive && f.is_dir) {
          setStatus("Counting items… " + count);
          const result = await sftpList(sid, f.path);
          if (result.path !== f.path || result.skipped) throw new Error("Folder changed or cannot be fully listed. Refresh and retry.");
          if (pending.length + count + result.entries.length > 10000) throw new Error("Choose a smaller tree (10,000 item limit).");
          for (const child of result.entries) {
            if (child.name.includes("/") || child.name === ".." || child.name === "." ||
                child.path !== f.path + "/" + child.name) throw new Error("Unexpected folder entry.");
            pending.push(child);
          }
        }
        if ((scope === "files" && f.is_dir) || (scope === "dirs" && !f.is_dir)) continue;
        if (applyMode(f)!==(f.perm & 0o7777) || (uid && +uid!==f.uid) || (gid && +gid!==f.gid)) targets.push(f);
      }
      if (abort.current) return;
      if (!targets.length) {setStatus("No changes needed."); return;}
      if (recursive || files.length>1 || (mask & value & 0o7000) || uid || gid) {
        const dirs = targets.filter(f=>f.is_dir).length;
        const choice = await ask({ title:"Change permissions on "+targets.length+" items?",
          message:(targets.length-dirs)+" files · "+dirs+(dirs===1?" folder · ":" folders · ")+skipped+" skipped. Completed changes cannot be undone automatically.",
          names:targets.map(f=>octal(applyMode(f))+"  "+f.path),
          allowSkip:false,overwriteLabel:"Apply changes",destructive:true });
        if (choice!=="overwrite" || abort.current) return;
      }
      const failed:string[] = [];
      // Children first, before removing access to parent directories.
      for (const f of targets.reverse()) {
        if (abort.current) break;
        setStatus("Applying "+(changed+failed.length+1)+" of "+targets.length+"…");
        const owner = uid || gid ? {uid:uid ? +uid : f.uid,gid:gid ? +gid : f.gid} : {};
        try {
          await fileAction(sid,{kind:"attributes",path:f.path,mode:applyMode(f),...owner,expected:[f.perm,f.uid,f.gid]});
          changed++;
        } catch (e) { failed.push(f.path+" · "+errorMessage(e)); }
      }
      refresh();
      if (failed.length || abort.current) {
        setError([changed+" applied · "+failed.length+" failed · "+(targets.length-changed-failed.length)+" stopped",...failed.slice(0,10)].join("\n"));
      } else close();
    } catch(e) { setError(errorMessage(e)); }
    finally { setStatus(previous=>previous==="No changes needed." ? previous : ""); setSaving(false); }
  }

  return <form className="file-info permissions" onSubmit={e=>{e.preventDefault();void apply();}}>
    <span>{files.length===1 ? first.path : files.length+" selected items"}</span>
    {files.length===1 && <small>{fmtSize(first.size)} · {fmtTime(first.mtime)}</small>}
    {blocked ? <span>Remove symbolic links from the selection to edit permissions.</span> :
    <fieldset disabled={saving}>
      <div className="perm-mode">
        <label>Mode<input pattern="[0-7]{3,4}" aria-label="Mode" required={!mixed || typed!==undefined}
          value={typed ?? (mixed ? "" : octal(value))} placeholder="Mixed" onChange={e=>{
            setTyped(e.target.value);
            if (/^[0-7]{3,4}$/.test(e.target.value)) {setMask(0o7777);setValue(parseInt(e.target.value,8));}
          }}/></label>
        <code>{mixed ? "Mixed permissions" : fmtPerm(value,first.is_dir)}</code>
      </div>
      <table><thead><tr><th>Access</th>{bits.map(b=><th key={b}>{b}</th>)}</tr></thead>
        <tbody>{["Owner","Group","Other"].map((name,i)=><tr key={name}><th>{name}</th>
          {bits.map((b,j)=><td key={b}><label>{bit(1 << (8-i*3-j),name+" "+b.toLowerCase())}</label></td>)}</tr>)}</tbody>
      </table>
      <details className="perm-details">
        <summary>Special permissions <small>{mixed & 0o7000 ? "Mixed" :
          special.filter((_, i) => value & (1 << (11 - i))).join(", ") || "None"}</small></summary>
        <div className="perm-special">{special.map((name,i)=><label key={name}>{bit(1 << (11-i),name)}{name}</label>)}</div>
      </details>
      <details className="perm-details">
        <summary>Ownership <small>UID {uid || same("uid") || "Mixed"} · GID {gid || same("gid") || "Mixed"}</small></summary>
      {(["uid","gid"] as const).map(field=>{
        const isUser = field==="uid";
        const options = isUser ? accounts?.users : accounts?.groups;
        const current = (isUser ? uid : gid) ?? same(field);
        const change = isUser ? setUid : setGid;
        return <div className="perm-id" key={field}>
          <label>{field.toUpperCase()}<input pattern="[0-9]+" inputMode="numeric" placeholder="Mixed" value={current}
            onChange={e=>change(e.target.value)}/></label>
          {!!options?.length && <FormSelect label={isUser?"Owner":"Group"} value={current || "keep"}
            disabled={saving} onChange={v => change(v === "keep" ? "" : v)}
            options={[{value:"keep",label:"Keep existing"},
              ...(!options.some(([,id])=>String(id)===current) && current ? [{value:current,label:current}] : []),
              ...Array.from(new Map(options.map(([name,id])=>[id,{value:String(id),label:name+" ("+id+")"}])).values())]}/>}
        </div>;
      })}
      </details>
      {files.some(f=>f.is_dir) && <FormSelect label="Apply to" value={scope} onChange={setScope} disabled={saving}
        options={[{value:"selection",label:"Selected items only"},{value:"files",label:"Files only · recursive"},
          {value:"dirs",label:"Folders only · recursive"},{value:"both",label:"Files and folders · recursive"}]}/>}
      {(recursive || files.length>1) && <small>Checkboxes change only the bits you touch. Enter an octal mode to replace all bits. Links are skipped.</small>}
      <AppButton type="submit" className="btn-mini">{recursive ? "Preview changes" : "Apply"}</AppButton>
    </fieldset>}
    {status && <span role="status">{status}</span>}
    {saving && <AppButton type="button" className="btn-mini" onClick={()=>{abort.current=true;}}>Stop</AppButton>}
    {error && <span role="alert">{error}</span>}
  </form>;
}
