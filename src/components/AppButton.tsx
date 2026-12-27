import { useState, type ComponentProps } from "react";
import { GlassLayer } from "./liquid-glass/glass-layer";
import { DEFAULT_SURFACE } from "./liquid-glass/glass-surface";

type Props = ComponentProps<"button"> & {
  /** List rows and embedded controls only need a lens during interaction. */
  quiet?: boolean;
};

// Keep native form submission, refs, drag targets and the existing layout of
// compound labels. GlassLayer is the same surface used by the kit's GlassButton.
export function AppButton({ quiet, children, ...props }: Props) {
  const [active, setActive] = useState(false);
  const tinted = /\b(primary|danger|tb-close)\b/.test(props.className ?? "");
  const interaction = quiet ? {
    onPointerEnter(e) {
      setActive(true);
      props.onPointerEnter?.(e);
    },
    onPointerLeave(e) {
      setActive(e.currentTarget.matches(":focus-visible"));
      props.onPointerLeave?.(e);
    },
    onFocus(e) {
      setActive(true);
      props.onFocus?.(e);
    },
    onBlur(e) {
      setActive(e.currentTarget.matches(":hover"));
      props.onBlur?.(e);
    },
  } satisfies ComponentProps<"button"> : {};

  return <button {...props} {...interaction} data-glass-host="" data-app-button={quiet ? "quiet" : "full"}>
    {(!quiet || active) && <GlassLayer surface={DEFAULT_SURFACE} material={tinted ? "tinted" : "clear"} pull={!quiet} />}
    {children}
  </button>;
}
