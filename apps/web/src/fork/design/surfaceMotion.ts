import { useEffect, useRef, useState } from "react";

import type { BrowserSurfaceMotion } from "~/browser/browserSurfaceStore";

import { DURATION, EASE, prefersReducedMotion, springEasing, type SpringName } from "./motion";

export interface MotionTrack {
  readonly property: "transform" | "clip-path" | "opacity";
  readonly durationMs: number;
  readonly easing: string;
}

export interface SurfaceMotionPlan {
  readonly from: BrowserSurfaceMotion;
  readonly to: BrowserSurfaceMotion;
  readonly tracks: readonly MotionTrack[];
  readonly hold?: boolean;
}

export function motionFrames(
  plan: SurfaceMotionPlan,
): readonly [BrowserSurfaceMotion, BrowserSurfaceMotion] {
  const transition = plan.tracks
    .map((track) => `${track.property} ${track.durationMs}ms ${track.easing}`)
    .join(", ");
  return [
    { ...plan.from, transition: "none" },
    { ...plan.to, transition },
  ];
}

export function planDurationMs(plan: SurfaceMotionPlan): number {
  return Math.max(0, ...plan.tracks.map((track) => track.durationMs));
}

const spring = (name: SpringName, property: MotionTrack["property"] = "transform"): MotionTrack => {
  const { easing, durationMs } = springEasing(name);
  return { property, durationMs, easing };
};

export const PEEK_ENTER: SurfaceMotionPlan = {
  from: { transform: "translateY(14px) scale(0.955)", transformOrigin: "50% 40%", opacity: 0 },
  to: { transform: "translateY(0) scale(1)", transformOrigin: "50% 40%", opacity: 1 },
  tracks: [spring("peek"), { property: "opacity", durationMs: 140, easing: EASE.fade }],
};

export const PEEK_EXIT: SurfaceMotionPlan = {
  from: { transform: "translateY(0) scale(1)", transformOrigin: "50% 40%", opacity: 1 },
  to: { transform: "translateY(6px) scale(0.97)", transformOrigin: "50% 40%", opacity: 0 },
  tracks: [
    { property: "transform", durationMs: DURATION.peekOut, easing: EASE.inOut },
    { property: "opacity", durationMs: DURATION.peekOut, easing: EASE.inOut },
  ],
  hold: true,
};

export function insetClip(
  rect: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  },
  radius: number,
): string {
  const px = (value: number) => `${Math.max(0, Math.round(value))}px`;
  return `inset(${px(rect.top)} ${px(rect.right)} ${px(rect.bottom)} ${px(rect.left)} round ${radius}px)`;
}

export function peekExpandPlan(insets: {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}): SurfaceMotionPlan {
  return {
    from: { clipPath: insetClip(insets, 14) },
    to: { clipPath: insetClip({ top: 0, right: 0, bottom: 0, left: 0 }, 10) },
    tracks: [{ property: "clip-path", durationMs: DURATION.peekExpand, easing: EASE.inOut }],
  };
}

export const SPLIT_REVEAL: SurfaceMotionPlan = {
  from: { clipPath: "inset(0px 0px 0px 100% round 8px)" },
  to: { clipPath: "inset(0px 0px 0px 0px round 8px)" },
  tracks: [{ property: "clip-path", durationMs: DURATION.splitReveal, easing: EASE.inOut }],
};

export function sidebarSlidePlan(offsetPx: number): SurfaceMotionPlan {
  return {
    from: { transform: `translateX(${Math.round(offsetPx)}px)` },
    to: { transform: "translateX(0px)" },
    tracks: [spring("sidebar")],
  };
}

function cancelPending(pending: {
  readonly frames: readonly number[];
  readonly timer: number | null;
}) {
  for (const frame of pending.frames) cancelAnimationFrame(frame);
  if (pending.timer !== null) window.clearTimeout(pending.timer);
}

export interface SurfaceMotionHandle {
  readonly motion: BrowserSurfaceMotion | undefined;
  readonly play: (plan: SurfaceMotionPlan, onDone?: () => void) => void;
}

export function useSurfaceMotion(): SurfaceMotionHandle {
  const [motion, setMotion] = useState<BrowserSurfaceMotion | undefined>(undefined);
  const pending = useRef<{ frames: number[]; timer: number | null }>({ frames: [], timer: null });

  const cancel = () => {
    cancelPending(pending.current);
    pending.current = { frames: [], timer: null };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels pending animation frames and timers when the surface unmounts
  useEffect(() => {
    const current = pending;
    return () => cancelPending(current.current);
  }, []);

  const play = (plan: SurfaceMotionPlan, onDone?: () => void) => {
    cancel();
    if (prefersReducedMotion()) {
      setMotion(plan.hold ? { opacity: plan.to.opacity ?? 1 } : undefined);
      onDone?.();
      return;
    }
    const [first, second] = motionFrames(plan);
    setMotion(first);
    const outer = requestAnimationFrame(() => {
      const inner = requestAnimationFrame(() => setMotion(second));
      pending.current.frames.push(inner);
    });
    pending.current.frames.push(outer);
    pending.current.timer = window.setTimeout(
      () => {
        if (!plan.hold) setMotion(undefined);
        onDone?.();
      },
      planDurationMs(plan) + 40,
    );
  };

  return { motion, play };
}

export function animateElement(
  element: Element | null,
  keyframes: Keyframe[],
  timing: { readonly durationMs: number; readonly easing: string },
): Animation | null {
  if (!element || prefersReducedMotion()) return null;
  return element.animate(keyframes, {
    duration: timing.durationMs,
    easing: timing.easing,
    fill: "backwards",
  });
}
