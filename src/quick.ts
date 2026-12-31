import type { Host } from "./types";
import { DEFAULT_GROUP } from "./util";

// Parse a destination only. Never invoke a shell or evaluate SSH options.
export function quickProfile(raw:string): Host | null {
  const text=raw.trim();
  if (!text || /[\r\n]/.test(raw)) return null;
  const command=/^ssh\s+(?:-p\s*(\d+)\s+)?(\S+)$/.exec(text);
  const address=command?.[2] ?? text.replace(/^ssh:\/\//i,"");
  const match=/^(?:([\w.][\w.+-]*)@)?(\[[a-fA-F0-9:.]+\]|[\w][\w.-]*)(?::(\d+))?$/.exec(address);
  if (!match || (command?.[1] && match[3])) return null;
  const port=Number(command?.[1] ?? match[3] ?? 22);
  if (!Number.isInteger(port) || port<1 || port>65535) return null;
  if (match[2].startsWith("[")) {
    try { new URL("http://"+match[2]); } catch { return null; }
  }
  const host=match[2].replace(/^\[|\]$/g,"");
  return {id:"",name:host,group:DEFAULT_GROUP,host,username:match[1] ?? "",port,
    auth:"password",key_path:null,save_password:false};
}
