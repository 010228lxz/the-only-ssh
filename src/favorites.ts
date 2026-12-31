import {create} from "zustand";
const key="the-only-ssh.favorites";
function read():string[] {
  try {
    const ids=JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(ids) ? ids.filter(id=>typeof id==="string") : [];
  } catch {return [];}
}
export const useFavorites=create<{ids:string[]}>(()=>({ids:read()}));
export function favorite(id:string,on:boolean) {
  const ids=useFavorites.getState().ids.filter(item=>item!==id);
  if(on) ids.unshift(id);
  try { localStorage.setItem(key,JSON.stringify(ids)); } catch { return false; }
  useFavorites.setState({ids});
  return true;
}
