import type { ReactNode } from "react";

// The glass canvases extend past their controls. Clip that extra drawing
// space inside the padded body before it can enlarge the scrollable area.
export default function PanelScroll({ className, children }: { className: string; children: ReactNode }) {
  return (
    <div className={`panel-scroll ${className}`}>
      <div className="panel-content">{children}</div>
    </div>
  );
}
