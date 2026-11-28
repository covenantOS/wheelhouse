/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in design.css. */
import { useEffect, useImperativeHandle, useRef, type Ref } from "react";

import { cn } from "~/lib/utils";
import { EASE, cursorTravelMs, prefersReducedMotion, type SpeedMode } from "../motion";

export type AgentGlowState = "acting" | "thinking" | "waiting" | "idle";

export function AgentRing({
  state,
  className,
}: {
  readonly state: AgentGlowState;
  readonly className?: string;
}) {
  return (
    <div
      aria-hidden
      className={cn("wh-agent-glow", `is-${state}`, className)}
      data-agent-glow={state}
    >
      <div className="wh-agent-glow-ring" />
    </div>
  );
}

export interface AgentCursorHandle {
  readonly moveTo: (x: number, y: number) => Promise<void>;
  readonly click: () => Promise<void>;
}

export interface AgentCursorProps {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly speed?: SpeedMode;
  readonly action?: string;
  readonly handleRef?: Ref<AgentCursorHandle>;
}

export function AgentCursor({ name, x, y, speed = "normal", action, handleRef }: AgentCursorProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const position = useRef({ x, y });

  useImperativeHandle(handleRef, () => ({
    moveTo: async (nextX, nextY) => {
      const element = ref.current;
      if (!element) return;
      const from = position.current;
      position.current = { x: nextX, y: nextY };
      const distance = Math.hypot(nextX - from.x, nextY - from.y);
      const duration = prefersReducedMotion() ? 0 : cursorTravelMs(distance, speed);
      const animation = element.animate(
        [
          { transform: `translate(${from.x}px, ${from.y}px)` },
          { transform: `translate(${nextX}px, ${nextY}px)` },
        ],
        { duration, easing: EASE.inOut, fill: "forwards" },
      );
      await animation.finished.catch(() => undefined);
    },
    click: async () => {
      const element = ref.current;
      if (!element) return;
      const ripple = document.createElement("span");
      ripple.className = "wh-agent-ripple";
      element.append(ripple);
      const reduced = prefersReducedMotion();
      const arrow = element.querySelector<SVGElement>(".wh-agent-cursor-arrow");
      arrow?.animate(
        [{ transform: "scale(1)" }, { transform: "scale(0.88)" }, { transform: "scale(1)" }],
        {
          duration: reduced ? 0 : 160,
          easing: EASE.out,
        },
      );
      const run = ripple.animate(
        reduced
          ? [{ opacity: 0.6 }, { opacity: 0 }]
          : [
              { transform: "translate(-50%, -50%) scale(0.4)", opacity: 0.55 },
              { transform: "translate(-50%, -50%) scale(1.6)", opacity: 0 },
            ],
        { duration: 320, easing: EASE.out, fill: "forwards" },
      );
      await run.finished.catch(() => undefined);
      ripple.remove();
    },
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- places the cursor node at its first point before Web Animations move it
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.transform = `translate(${position.current.x}px, ${position.current.y}px)`;
  }, []);

  return (
    <div ref={ref} className="wh-agent-cursor" aria-hidden="true">
      <svg className="wh-agent-cursor-arrow" width="22" height="24" viewBox="0 0 22 24">
        <path
          d="M2.5 2.2 L19.2 11.3 L11.6 13.1 L8.1 20.6 Z"
          fill="var(--wh-carbon)"
          stroke="var(--wh-sheet)"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
      <span className="wh-agent-cursor-plate">
        {name}
        {action ? <span className="wh-agent-cursor-action">{action}</span> : null}
      </span>
    </div>
  );
}
