import type { PointerEvent } from "react";

// Only the narrow rim responds to the pointer. Text and field contrast stay fixed.
export function followRim(event: PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const surface = event.currentTarget;
  const rect = surface.getBoundingClientRect();
  surface.style.setProperty("--rim-x", (event.clientX - rect.left) + "px");
  surface.style.setProperty("--rim-y", (event.clientY - rect.top) + "px");
}
