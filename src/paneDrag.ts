import type { PointerEvent as ReactPointerEvent } from "react";
import { leaves, type PaneDrop, type PaneEdge } from "./layout";
import { useStore } from "./store";
import { floatTab } from "./floating";
import { terminals } from "./util";
import "./paneDrag.css";

type Destination = PaneDrop | { kind: "window" };

type Preview = {
  label: string;
  drop?: Destination;
  rect?: { left: number; top: number; width: number; height: number };
};

function panePreview(pane: HTMLElement, x: number, y: number, wholeTab: boolean): Preview {
  const target = pane.dataset.paneId!;
  // A deep split may be larger than its scroll container. Keep every drop
  // edge reachable, including the far side of a partially hidden terminal.
  const box = pane.getBoundingClientRect();
  const viewport = pane.closest(".pane-scroll")!.getBoundingClientRect();
  const left = Math.max(box.left, viewport.left), top = Math.max(box.top, viewport.top);
  const width = Math.min(box.right, viewport.right) - left;
  const height = Math.min(box.bottom, viewport.bottom) - top;
  const px = (x - left) / width, py = (y - top) / height;
  const nearest = Math.min(px, py, 1 - px, 1 - py);
  if (nearest > .25) {
    return wholeTab ? { label: "Move to an edge to split" } :
      { label: "Swap panes", drop: { kind: "swap", target }, rect: { left, top, width, height } };
  }
  const edge: PaneEdge = nearest === px ? "left" : nearest === py ? "top" :
    nearest === 1 - px ? "right" : "bottom";
  const horizontal = edge === "left" || edge === "right";
  return {
    label: "Split " + edge, drop: { kind: "split", target, edge },
    rect: {
      left: edge === "right" ? left + width / 2 : left,
      top: edge === "bottom" ? top + height / 2 : top,
      width: horizontal ? width / 2 : width,
      height: horizontal ? height : height / 2,
    },
  };
}

function tabPreview(x: number, wholeTab: boolean): Preview {
  const tabs = Array.from(document.querySelectorAll<HTMLElement>("[data-terminal-tab]"));
  const strip = tabs[0].closest(".tb-tabs")!.getBoundingClientRect();
  const boxes = tabs.map(tab => tab.getBoundingClientRect());
  const next = boxes.findIndex(b => x < b.left + b.width / 2);
  const box = next === -1 ? boxes[boxes.length - 1] : boxes[next];
  const marker = next === -1 ? box.right + 2 : box.left - 4;
  return {
    label: wholeTab ? "Move tab" : "Move to new tab",
    drop: { kind: "tab", index: next === -1 ? tabs.length : next },
    rect: { left: Math.max(strip.left, Math.min(strip.right - 3, marker)), top: box.top, width: 3, height: box.height },
  };
}

// Pointer capture works with Tauri's native file-drop handler enabled. Capture
// on the body so previewing a different tab can safely hide the source pane.
export function startPaneDrag(event: ReactPointerEvent, sid: string, wholeTab: boolean) {
  if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest("button")) return;
  const origin = useStore.getState();
  const tab = origin.tabs.find(t => leaves(t).includes(sid));
  if (!tab || origin.restoring) return;
  const dragged = wholeTab ? leaves(tab) : [sid];
  const { pointerId, clientX, clientY } = event;
  const controller = new AbortController();
  const options = { signal: controller.signal, capture: true };
  let dragging = false;
  let hovering: string | undefined;
  let hoverTimer: number | undefined;
  let previewed: string | undefined;
  const zone = document.createElement("div");
  const hint = document.createElement("div");
  zone.className = "pane-drop-zone";
  hint.className = "pane-drag-hint";

  function hit(x: number, y: number): Preview {
    const el = document.elementFromPoint(x, y);
    const over = el?.closest<HTMLElement>("[data-terminal-tab]")?.dataset.terminalTab;
    if (hovering !== over) {
      clearTimeout(hoverTimer);
      hovering = over;
      if (over && !dragged.includes(over)) {
        hoverTimer = window.setTimeout(() => {
          const state = useStore.getState();
          if (state.tabs === origin.tabs && (state.activeId !== over || state.view !== "terminal") &&
              !document.querySelector(".window-content[inert]")) {
            previewed = over;
            state.setActive(over);
          }
        }, 400);
      }
    }
    const button = el?.closest("[data-float]");
    if (button || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) {
      return { label: "Move to new window", drop: {kind:"window"}, rect: button?.getBoundingClientRect() };
    }
    if (el?.closest(".tb-tabs, .tb-tab-add, .tb-fill")) return tabPreview(x, wholeTab);
    const pane = el?.closest<HTMLElement>("[data-pane-id]");
    if (pane && !dragged.includes(pane.dataset.paneId!)) return panePreview(pane, x, y, wholeTab);
    return { label: wholeTab ? "Drag to another pane or tab" : "Drag to a pane or the tab bar" };
  }

  function move(e: PointerEvent) {
    if (e.pointerId !== pointerId) return;
    if (useStore.getState().tabs !== origin.tabs || document.querySelector(".window-content[inert]")) return cancel();
    if (!dragging) {
      if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < 5) return;
      dragging = true;
      document.body.setPointerCapture(pointerId);
      document.body.classList.add("dragging-pane");
      document.body.append(zone, hint);
    }
    const { rect, drop, label } = hit(e.clientX, e.clientY);
    zone.hidden = !rect;
    if (rect && drop) {
      zone.dataset.edge = drop.kind === "split" ? drop.edge : drop.kind;
      Object.assign(zone.style, {
        left: rect.left + "px", top: rect.top + "px", width: rect.width + "px", height: rect.height + "px",
      });
    }
    hint.textContent = label;
    hint.style.left = Math.min(innerWidth - hint.offsetWidth - 8, e.clientX + 14) + "px";
    hint.style.top = (e.clientY > innerHeight - 60 ? e.clientY - 48 : e.clientY + 18) + "px";
  }

  function end(drop?: Destination) {
    controller.abort();
    clearTimeout(hoverTimer);
    if (!dragging) return;
    if (document.body.hasPointerCapture(pointerId)) document.body.releasePointerCapture(pointerId);
    zone.remove();
    hint.remove();
    document.body.classList.remove("dragging-pane");
    const state = useStore.getState();
    const blocked = !!document.querySelector(".window-content[inert]");
    if (!blocked && state.tabs === origin.tabs && drop?.kind === "window") {
      void floatTab(sid, wholeTab, true);
      return;
    }
    const moved = !blocked && state.tabs === origin.tabs && drop && drop.kind !== "window" && state.dropPane(sid, wholeTab, drop);
    if (!moved && previewed === state.activeId && origin.activeId && state.tabs === origin.tabs) {
      state.setActive(origin.activeId, origin.view);
    }
    const current = useStore.getState();
    if (!blocked && current.activeId && !current.finding && current.view === "terminal") {
      terminals.get(current.activeId)?.term.focus();
    }
  }
  const cancel = () => end();
  window.addEventListener("pointermove", move, options);
  window.addEventListener("pointerup", e => {
    if (e.pointerId === pointerId) end(dragging && useStore.getState().tabs === origin.tabs ? hit(e.clientX, e.clientY).drop : undefined);
  }, options);
  window.addEventListener("pointercancel", e => { if (e.pointerId === pointerId) cancel(); }, options);
  document.body.addEventListener("lostpointercapture", e => {
    if (e.target === document.body && e.pointerId === pointerId) cancel();
  }, options);
  window.addEventListener("blur", cancel, { signal: controller.signal });
  window.addEventListener("keydown", e => {
    if (e.key === "Escape" && dragging) {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  }, options);
}
