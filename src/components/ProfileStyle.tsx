import type { LucideIcon } from "lucide-react";
import { Box, Braces, Database, Globe, HardDrive, Server } from "lucide-react";
import { create } from "zustand";

const icons = { Server, Database, Globe, Container: Box, Code: Braces, Storage: HardDrive };
const colors = ["Blue", "Purple", "Amber", "Teal", "Orange", "Indigo"];
export type ProfileStyle = { icon?: keyof typeof icons; color?: number };
const key = "the-only-ssh.profileStyles";
type Styles = Record<string, ProfileStyle>;
function load(): Styles {
  try { return JSON.parse(localStorage.getItem(key) || "{}") ?? {}; }
  catch { return {}; }
}
export const useStyles = create<Styles>(() => load());
export function saveStyle(id: string, style: ProfileStyle) {
  const next = { ...useStyles.getState(), [id]: style };
  try { localStorage.setItem(key, JSON.stringify(next)); }
  catch { return false; }
  useStyles.setState(next);
  return true;
}
export function hostIcon(name: string) {
  if (/postgres|mysql|redis|database|\bdb\b/i.test(name)) return Database;
  if (/web|www|proxy/i.test(name)) return Globe;
  if (/build|docker|container/i.test(name)) return Box;
  if (/api|dev/i.test(name)) return Braces;
  if (/storage|nas\b|backup/i.test(name)) return HardDrive;
  return Server;
}

export function chosenIcon(style?: ProfileStyle) {
  return style?.icon && Object.prototype.hasOwnProperty.call(icons, style.icon) ? icons[style.icon] : undefined;
}
export function StylePicker({ value, change, disabled }: {
  value: ProfileStyle; change: (style: ProfileStyle) => void; disabled: boolean;
}) {
  return <fieldset className="profile-style" disabled={disabled}>
    <legend>Icon and colour</legend>
    <div>{Object.entries(icons).map(([name, Icon]) =>
      <button type="button" key={name} title={name + " icon"} aria-pressed={value.icon === name}
        onClick={() => change({...value, icon: value.icon === name ? undefined : name as ProfileStyle["icon"]})}>
        <Icon size={16}/>
      </button>)}</div>
    <div>{colors.map((name, color) =>
      <button type="button" key={name} title={name} data-color={color} aria-pressed={value.color === color}
        onClick={() => change({...value, color: value.color === color ? undefined : color})}><i/></button>)}</div>
    <button type="button" onClick={() => change({})}>Auto</button>
  </fieldset>;
}

export function HostMark({ id, fallback, size }: { id: string; fallback?: LucideIcon; size: number }) {
  const style = useStyles(styles => styles["host:" + id]);
  const Icon = chosenIcon(style) ?? (style?.color != null ? Server : fallback);
  return Icon ? <Icon className="host-mark" data-color={style?.color} size={size}/> : null;
}
