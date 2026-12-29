import { useState } from "react";
import { useStore } from "../store";

// An inert window still paints its top-layer menus above the command palette.
// Close them in the same render that opens the palette.
export function useDesktopMenu<T extends string | boolean | null>(closed: T) {
  const palette = useStore(state => state.tool?.kind === "palette");
  const [menu, setMenu] = useState<T>(closed);
  if (palette && menu !== closed) setMenu(closed);
  const menuProps = (kind: NonNullable<T>) => ({
    open: menu === kind,
    onOpenChange: (open: boolean) => setMenu(current => open ? kind : current === kind ? closed : current),
  });
  return { menu, setMenu, menuProps };
}
