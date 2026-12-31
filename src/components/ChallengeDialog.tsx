import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { respond, useChallenge, type Challenge } from "../challenge";
import { useStore } from "../store";

export default function ChallengeDialog({request:c}:{request:Challenge}) {
  const cancel = useStore(s=>s.stopWaiting);
  const [sending,setSending] = useState(false);
  return <div className="modal-mask challenge-mask">
    <form className="modal challenge" role="dialog" aria-modal="true" aria-labelledby="challenge-title"
      autoComplete="off" onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();cancel();}}}
      onSubmit={async e=>{
        e.preventDefault();
        if(sending) return;
        const form=e.currentTarget;
        const answers=Array.from(form.querySelectorAll("input"),input=>input.value);
        form.reset();
        setSending(true);
        try {
          await respond(c.id,answers);
          if(useChallenge.getState().current===c) useChallenge.setState({current:null});
        } catch {
          cancel();
          useStore.getState().showToast("This prompt expired. Reconnect to try again.");
        }
      }}>
      <h2 id="challenge-title"><ShieldCheck size={20}/> SSH verification</h2>
      <strong dir="ltr">{c.username}@{c.host} · Port {c.port}</strong>
      <small>These prompts come from the server. Responses are never saved.</small>
      {c.name && <b dir="auto">{c.name}</b>}
      {c.instructions && <div dir="auto">{c.instructions}</div>}
      {c.prompts.map((p,i)=><label key={i} className="field"><span dir="auto">{p.label || 'Response '+(i+1)}</span>
        <input autoFocus={i===0} type={p.echo?"text":"password"} disabled={sending} autoComplete="off"
          autoCapitalize="off" spellCheck={false} maxLength={4096}/></label>)}
      <div className="modal-btns">
        <button type="button" className="btn-ghost" onClick={cancel}>Cancel</button>
        <button autoFocus={!c.prompts.length} className="btn-primary" disabled={sending}>Continue</button>
      </div>
    </form>
  </div>;
}
