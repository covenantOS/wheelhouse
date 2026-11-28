/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in design.css. */
import { useLayoutEffect, useRef, useState, type Ref } from "react";

import { AgentCursor, type AgentCursorHandle } from "../primitives/AgentGlow";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface AgentStageProps {
  readonly ghostSelector?: string;
  readonly cursorSelector?: string;
  readonly cursorRef?: Ref<AgentCursorHandle>;
}

export function AgentStage({ ghostSelector, cursorSelector, cursorRef }: AgentStageProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [ghost, setGhost] = useState<Box | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the guest page's DOM, which lives outside this tree, to place the ghost outline and cursor
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const origin = host.getBoundingClientRect();
    const measure = (selector: string | undefined) => {
      if (!selector) return null;
      const target = document.querySelector(selector);
      if (!target) return null;
      const rect = target.getBoundingClientRect();
      return {
        x: rect.left - origin.left,
        y: rect.top - origin.top,
        w: rect.width,
        h: rect.height,
      };
    };
    let attempts = 0;
    let frame = 0;
    const place = () => {
      const ghostBox = measure(ghostSelector);
      const cursorBox = measure(cursorSelector) ?? ghostBox;
      if ((!ghostBox || !cursorBox) && attempts++ < 120) {
        frame = requestAnimationFrame(place);
        return;
      }
      setGhost(ghostBox);
      setCursor(
        cursorBox
          ? { x: cursorBox.x + cursorBox.w * 0.3, y: cursorBox.y + cursorBox.h * 0.55 }
          : { x: 320, y: 240 },
      );
    };
    place();
    return () => cancelAnimationFrame(frame);
  }, [ghostSelector, cursorSelector]);

  return (
    <div ref={ref} style={{ position: "absolute", inset: 0 }}>
      {ghost ? (
        <div
          className="wh-ghost-target"
          style={{ left: ghost.x, top: ghost.y, width: ghost.w, height: ghost.h }}
          aria-hidden="true"
        />
      ) : null}
      {cursor ? (
        <AgentCursor
          name="Claude Code"
          action="typing"
          x={cursor.x}
          y={cursor.y}
          {...(cursorRef ? { handleRef: cursorRef } : {})}
        />
      ) : null}
    </div>
  );
}
