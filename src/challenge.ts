import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";

export type Challenge = {
  id: string; attempt: string; host: string; port: number; username: string;
  name: string; instructions: string; prompts: {label:string; echo:boolean}[];
};
export const useChallenge = create<{current: Challenge | null}>(() => ({current:null}));
export const respond = (id:string, answers:string[] | null) =>
  invoke<void>("answer_challenge", {id,answers});

export function clearChallenge(attempt:string) {
  const c = useChallenge.getState().current;
  if (c?.attempt !== attempt) return;
  useChallenge.setState({current:null});
  void respond(c.id,null).catch(()=>{});
}

// Start listening before invoking connect_host. A dismissed attempt can still
// receive a late challenge and must cancel it instead of taking over the UI.
export async function withChallenges<T>(attempt:string, active:()=>boolean, connect:()=>Promise<T>) {
  const off = await listen<Challenge>("auth:prompt", ({payload}) => {
    if (payload.attempt !== attempt) return;
    if (active()) useChallenge.setState({current:payload});
    else void respond(payload.id,null).catch(()=>{});
  });
  try { return await connect(); }
  finally { off(); clearChallenge(attempt); }
}
