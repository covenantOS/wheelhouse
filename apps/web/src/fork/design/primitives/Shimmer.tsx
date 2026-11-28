/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in design.css. */
import type { CSSProperties, ReactNode } from "react";

import { cn } from "~/lib/utils";

export interface ShimmerProps {
  readonly active?: boolean;
  readonly as?: "span" | "div";
  readonly width?: CSSProperties["width"];
  readonly height?: CSSProperties["height"];
  readonly className?: string;
  readonly children?: ReactNode;
}

export function Shimmer({
  active = true,
  as = "span",
  width,
  height,
  className,
  children,
}: ShimmerProps) {
  const Element = as;
  const placeholder = children === undefined;
  return (
    <Element
      className={cn(
        "wh-shimmer",
        placeholder && "is-placeholder",
        active && "is-active",
        className,
      )}
      style={placeholder ? { width, height } : undefined}
      aria-busy={active || undefined}
    >
      {children}
    </Element>
  );
}
