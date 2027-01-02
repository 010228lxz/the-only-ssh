// Adapted from React Bits BranchedMenu. Each sibling owns its segment of
// the trunk so nested folders can change height as remote listings arrive.
import { useState, type ReactNode, type CSSProperties, type KeyboardEvent } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowDown01Icon, Folder01Icon, FolderOpenIcon, Home01Icon, StarIcon } from "@hugeicons/core-free-icons";
import { usePresence } from "./usePresence";
import "./BranchedMenu.css";

export type BranchItem = {
  value: string;
  label: string;
  icon?: "home" | "star";
  open?: boolean;
  children?: () => BranchItem[];
  detail?: ReactNode;
};

type Props = {
  label?: string;
  items: BranchItem[];
  active: string;
  onSelect: (path: string) => void;
  onToggle?: (path: string, open: boolean) => void;
};

function Fold({ open, children }: { open: boolean; children: () => ReactNode }) {
  const present = usePresence(open);
  return present ? (
    <div className="branched-menu__body" aria-hidden={!open} inert={!open}>
      <div className="branched-menu__fold">{children()}</div>
    </div>
  ) : null;
}

function Branches({ items, active, onSelect, onToggle, depth = 0 }: Props & { depth?: number }) {
  const selected = items.findIndex(({ value, children }) =>
    value === active || (children && active.startsWith(value === "/" ? "/" : value + "/")));
  return items.map((item, i) => {
    const { value, label, open, children } = item;
    const current = value === active;
    const action = open ? "Collapse" : "Expand";
    const icon = item.icon === "home" ? Home01Icon : item.icon === "star" ? StarIcon : open ? FolderOpenIcon : Folder01Icon;
    return (
      <div key={value} className="branched-menu__section" style={{ "--depth": depth } as CSSProperties}
        data-through={i < selected || undefined} data-route={i === selected || undefined}>
        {depth > 0 && (
          <span className="branched-menu__lines" aria-hidden="true">
            <svg width="14" height="16">
              <path className="branched-menu__base" d="M1 0 V7 Q1 15 9 15 H13" />
              <path className="branched-menu__reach" d="M1 0 V7 Q1 15 9 15 H13" pathLength="1" />
            </svg>
          </span>
        )}
        <div className="branched-menu__row" data-folder={value === "." ? undefined : value}>
          {children && (
            <button type="button" className="branched-menu__chevron" aria-label={action + " " + label}
              title={action} aria-expanded={!!open} onClick={() => onToggle?.(value, !open)}>
              <HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="branched-menu__item" title={value === "." ? label : value}
            aria-current={current ? "location" : undefined} onClick={() => onSelect(value)}>
            <HugeiconsIcon icon={icon} size={16} strokeWidth={1.8} aria-hidden="true" />
            <span>{label}</span>
          </button>
        </div>
        {children && <Fold open={!!open}>{() => (
          <>
            {item.detail && <div className="branched-menu__detail">{item.detail}</div>}
            <Branches items={children()} depth={depth + 1} active={active} onSelect={onSelect} onToggle={onToggle} />
          </>
        )}</Fold>}
      </div>
    );
  });
}

// Keep native Tab and Enter behavior. Arrows can traverse folders without
// stopping separately at each disclosure button.
function browse(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !event.key.startsWith("Arrow")) return;
  const row = (event.target as HTMLElement).closest(".branched-menu__row");
  if (!row) return;
  const item = row.querySelector<HTMLButtonElement>(".branched-menu__item");
  if (!item) return;
  event.preventDefault();
  event.stopPropagation();
  const toggle = row.querySelector<HTMLButtonElement>("[aria-expanded]");
  const right = event.key === "ArrowRight";
  if (right || event.key === "ArrowLeft") {
    if (!toggle) return;
    if (toggle.getAttribute("aria-expanded") !== String(right)) {
      toggle.click();
      item.focus();
      return;
    }
    const section = row.parentElement!;
    const target = right ? section.querySelector(".branched-menu__section") : section.parentElement?.closest(".branched-menu__section");
    target?.querySelector<HTMLButtonElement>(":scope > .branched-menu__row > .branched-menu__item")?.focus();
    return;
  }
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".branched-menu__item:not([inert] *)"));
  rows[rows.indexOf(item) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}

export default function BranchedMenu({ label, ...props }: Props) {
  const [open, setOpen] = useState(true);
  return (
    <nav className="branched-menu" onKeyDown={browse} aria-label={label ?? "Folders"}>
      {label && <button type="button" className="branched-menu__head" aria-expanded={open}
        onClick={() => setOpen(!open)}>
        {label}<HugeiconsIcon icon={ArrowDown01Icon} size={15} aria-hidden="true" />
      </button>}
      <Fold open={open}>{() => <Branches {...props} depth={props.onToggle ? 0 : 1} />}</Fold>
    </nav>
  );
}
