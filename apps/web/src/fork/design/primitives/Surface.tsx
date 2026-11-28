/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in design.css. */
import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "~/lib/utils";

export type SurfaceLevel = "frame" | "page" | "well" | "popover" | "sheet";

export interface SurfaceProps extends HTMLAttributes<HTMLDivElement> {
  readonly level: SurfaceLevel;
  readonly material?: "solid" | "translucent";
  readonly children?: ReactNode;
}

export function Surface({ level, material = "solid", className, children, ...rest }: SurfaceProps) {
  return (
    <div
      {...rest}
      className={cn(
        "wh-surface",
        `wh-surface--${level}`,
        material === "translucent" && "is-translucent",
        className,
      )}
    >
      {children}
    </div>
  );
}
