/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in design.css. */
import { useLayoutEffect, useRef } from "react";

import { cn } from "~/lib/utils";
import { EASE, prefersReducedMotion, springEasing, stampRotation } from "../motion";

export type StampKind = "approved" | "void" | "done" | "held";

const STAMP_LABEL: Record<StampKind, string> = {
  approved: "Approved",
  void: "Denied",
  done: "Done",
  held: "On hold",
};

export interface StampProps {
  readonly kind: StampKind;
  readonly seed: string;
  readonly detail?: string;
  readonly animate?: boolean;
  readonly className?: string;
}

export function Stamp({ kind, seed, detail, animate = true, className }: StampProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const rotate = stampRotation(seed);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the stamp's Web Animations on its node once it mounts
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !animate) return;
    if (prefersReducedMotion()) {
      element.animate([{ opacity: 0 }, { opacity: 0.94 }], { duration: 120, fill: "both" });
      return;
    }
    const settle = springEasing("stamp");
    element.animate(
      [
        {
          transform: `rotate(${rotate}deg) scale(1.7)`,
          opacity: 0,
          filter: "blur(3px)",
          offset: 0,
        },
        {
          transform: `rotate(${rotate}deg) scale(0.94)`,
          opacity: 0.94,
          filter: "blur(0px)",
          offset: 1,
        },
      ],
      { duration: 90, easing: EASE.stampDown, fill: "backwards", id: "wh-stamp-down" },
    );
    element.animate(
      [
        { transform: `rotate(${rotate}deg) scale(0.94)` },
        { transform: `rotate(${rotate}deg) scale(1)` },
      ],
      {
        duration: settle.durationMs,
        easing: settle.easing,
        delay: 90,
        fill: "forwards",
        id: "wh-stamp-settle",
      },
    );
  }, [animate, rotate]);

  return (
    <div
      ref={ref}
      className={cn("wh-stamp", `is-${kind}`, className)}
      style={{ transform: `rotate(${rotate}deg)` }}
      role="img"
      aria-label={detail ? `${STAMP_LABEL[kind]}, ${detail}` : STAMP_LABEL[kind]}
    >
      <span className="wh-stamp-label">{STAMP_LABEL[kind]}</span>
      {detail ? <span className="wh-stamp-detail">{detail}</span> : null}
    </div>
  );
}
