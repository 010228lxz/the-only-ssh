import { useStore } from "../store";

// Keep the launch geometry local to this one palette invocation. Shortcuts
// and prefilled commands open their own tools and never inherit a click.
const launches = new WeakMap<object, { button: HTMLButtonElement; rect: DOMRect }>();

export function openSearch(button: HTMLButtonElement) {
  const tool = { kind: "palette" } as const;
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const rect = button.getBoundingClientRect();
    if (rect.width && rect.height) launches.set(tool, { button, rect });
  }
  useStore.getState().openTool(tool);
}

export function getSearchOrigin() {
  const { tool } = useStore.getState();
  return tool && launches.get(tool);
}
