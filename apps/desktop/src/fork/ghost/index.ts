import * as Layer from "effect/Layer";

import type { SpeedMode } from "@t3tools/contracts";

export interface GhostTarget {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly typedText?: string | undefined;
}

export interface GhostCdpSession {
  readonly send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}

let sequence = 0;

const speedLabel: Record<SpeedMode, string> = {
  lightning: "Lightning",
  quick: "Quick preview",
  normal: "Agent action",
  careful: "Esc to stop this action",
  step: "Waiting for Next",
};

const expressionFor = (
  id: string,
  target: GhostTarget,
  speed: SpeedMode,
  present: boolean,
) => `(() => {
  const current = document.getElementById(${JSON.stringify(id)});
  if (current) current.remove();
  if (!${JSON.stringify(present)}) return true;
  const target = ${JSON.stringify({ ...target, typedText: target.typedText === undefined ? null : "••••••••" }).replace(/</g, "\\u003c")};
  const root = document.createElement("div");
  root.id = ${JSON.stringify(id)};
  root.setAttribute("role", "status");
  root.setAttribute("aria-label", ${JSON.stringify(speedLabel[speed])});
  root.style.cssText = "position:absolute;z-index:2147483646;pointer-events:none;box-sizing:border-box;border:2px solid #efb725;border-radius:7px;box-shadow:0 0 0 3px rgba(239,183,37,.18);font:600 12px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;color:#302404";
  root.style.left = (target.x - 4) + "px";
  root.style.top = (target.y - 4) + "px";
  root.style.width = (target.width + 8) + "px";
  root.style.height = (target.height + 8) + "px";
  const label = document.createElement("span");
  label.textContent = ${JSON.stringify(speedLabel[speed])};
  label.style.cssText = "position:absolute;left:-2px;bottom:calc(100% + 6px);white-space:nowrap;padding:5px 8px;border-radius:6px;background:#f7c843;box-shadow:0 3px 12px rgba(0,0,0,.18)";
  root.appendChild(label);
  if (target.typedText !== null) {
    const text = document.createElement("span");
    text.textContent = target.typedText;
    text.style.cssText = "position:absolute;left:0;top:100%;margin-top:5px;padding:4px 7px;border-radius:5px;background:#25231e;color:#fff;letter-spacing:1px";
    root.appendChild(text);
  }
  document.documentElement.appendChild(root);
  return true;
})()`;

export const ghostExpression = (
  id: string,
  target: GhostTarget,
  speed: SpeedMode,
  present = true,
) => expressionFor(id, target, speed, present);

export async function previewFor(
  cdp: GhostCdpSession,
  target: GhostTarget,
  speed: SpeedMode,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  const id = `wheelhouse-ghost-${++sequence}`;
  await cdp.send("Runtime.evaluate", {
    expression: expressionFor(id, target, speed, true),
    returnByValue: true,
  });
  const remove = () =>
    cdp
      .send("Runtime.evaluate", {
        expression: expressionFor(id, target, speed, false),
        returnByValue: true,
      })
      .then(
        () => undefined,
        () => undefined,
      );
  if (signal.aborted) {
    await remove();
    return;
  }
  await new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
  await remove();
}

export const layer: Layer.Layer<never> = Layer.empty;
