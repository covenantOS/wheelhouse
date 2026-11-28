export interface SpringSpec {
  readonly response: number;
  readonly dampingRatio: number;
}

export interface SpringSample {
  readonly t: number;
  readonly value: number;
  readonly velocity: number;
}

export const EASE = {
  out: "cubic-bezier(0.23, 1, 0.32, 1)",
  inOut: "cubic-bezier(0.77, 0, 0.175, 1)",
  list: "cubic-bezier(0.25, 0.1, 0.25, 1)",
  fade: "cubic-bezier(0, 0, 0.58, 1)",
  stampDown: "cubic-bezier(0.55, 0, 0.9, 0.4)",
  linear: "linear",
} as const;

export const SPRING = {
  sidebar: { response: 0.215, dampingRatio: 0.79 },
  sidebarPeek: { response: 0.18, dampingRatio: 0.8 },
  space: { response: 0.25, dampingRatio: 1 },
  popover: { response: 0.25, dampingRatio: 0.75 },
  peek: { response: 0.25, dampingRatio: 0.86 },
  sheet: { response: 0.34, dampingRatio: 0.9 },
  stamp: { response: 0.17, dampingRatio: 0.55 },
  cursor: { response: 0.16, dampingRatio: 0.92 },
} as const satisfies Record<string, SpringSpec>;

export type SpringName = keyof typeof SPRING;

export const DURATION = {
  instant: 0,
  press: 120,
  hover: 120,
  rowSlide: 140,
  rowFade: 100,
  keySpaceSwitch: 120,
  popoverOut: 100,
  peekOut: 150,
  peekExpand: 260,
  splitReveal: 240,
  splitDissolve: 180,
  commandMorph: 130,
  toastIn: 260,
  toastOut: 160,
  stampDown: 90,
  tearAway: 220,
  stripUnroll: 260,
  yoloHold: 1200,
  holdRelease: 200,
  ringDrawOn: 420,
  ringLap: 2400,
  ringOut: 200,
  clickRipple: 320,
  ghostDrawOn: 160,
  officeFrameMs: 1000 / 30,
} as const;

export type DurationName = keyof typeof DURATION;

export function springCoefficients({ response, dampingRatio }: SpringSpec) {
  const stiffness = ((2 * Math.PI) / response) ** 2;
  const damping = (4 * Math.PI * dampingRatio) / response;
  return { mass: 1, stiffness, damping };
}

export function springValue(spec: SpringSpec, t: number, initialVelocity = 0): SpringSample {
  const omega = (2 * Math.PI) / spec.response;
  const zeta = spec.dampingRatio;
  const x0 = -1;
  const v0 = initialVelocity;
  let x: number;
  let v: number;
  if (zeta < 1) {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const envelope = Math.exp(-zeta * omega * t);
    const a = x0;
    const b = (v0 + zeta * omega * x0) / wd;
    x = envelope * (a * Math.cos(wd * t) + b * Math.sin(wd * t));
    v =
      envelope *
      ((b * wd - zeta * omega * a) * Math.cos(wd * t) -
        (a * wd + zeta * omega * b) * Math.sin(wd * t));
  } else if (zeta === 1) {
    const envelope = Math.exp(-omega * t);
    const b = v0 + omega * x0;
    x = envelope * (x0 + b * t);
    v = envelope * (b - omega * (x0 + b * t));
  } else {
    const root = omega * Math.sqrt(zeta * zeta - 1);
    const r1 = -zeta * omega + root;
    const r2 = -zeta * omega - root;
    const c2 = (v0 - r1 * x0) / (r2 - r1);
    const c1 = x0 - c2;
    x = c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t);
    v = c1 * r1 * Math.exp(r1 * t) + c2 * r2 * Math.exp(r2 * t);
  }
  return { t, value: 1 + x, velocity: v };
}

export function springSettleTime(spec: SpringSpec, tolerance = 0.001, initialVelocity = 0): number {
  const step = 1 / 240;
  let lastOutside = 0;
  for (let t = 0; t <= 5; t += step) {
    const sample = springValue(spec, t, initialVelocity);
    if (Math.abs(1 - sample.value) > tolerance || Math.abs(sample.velocity) > tolerance * 10) {
      lastOutside = t;
    }
  }
  return Math.min(5, lastOutside + step);
}

export function springPeak(spec: SpringSpec): number {
  const settle = springSettleTime(spec);
  let peak = 0;
  for (let t = 0; t <= settle; t += 1 / 240) peak = Math.max(peak, springValue(spec, t).value);
  return peak;
}

export interface LinearEasing {
  readonly easing: string;
  readonly durationMs: number;
}

export function springToLinear(
  spec: SpringSpec,
  options: { readonly samples?: number; readonly initialVelocity?: number } = {},
): LinearEasing {
  const samples = options.samples ?? 40;
  const settle = springSettleTime(spec, 0.001, options.initialVelocity ?? 0);
  const points: string[] = [];
  for (let index = 0; index <= samples; index += 1) {
    const t = (settle * index) / samples;
    const value = index === samples ? 1 : springValue(spec, t, options.initialVelocity ?? 0).value;
    points.push(String(Math.round(value * 10000) / 10000));
  }
  return { easing: `linear(${points.join(", ")})`, durationMs: Math.round(settle * 1000) };
}

const linearCache = new Map<string, LinearEasing>();

export function springEasing(name: SpringName): LinearEasing {
  const cached = linearCache.get(name);
  if (cached) return cached;
  const result = springToLinear(SPRING[name]);
  linearCache.set(name, result);
  return result;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export type SpeedMode = "lightning" | "quick" | "normal" | "careful" | "step";

const SPEED_SCALE: Record<SpeedMode, number> = {
  lightning: 0,
  quick: 0.5,
  normal: 1,
  careful: 1.5,
  step: 1.5,
};

export function cursorTravelMs(distancePx: number, mode: SpeedMode = "normal"): number {
  const base = Math.min(420, Math.max(160, 120 + distancePx * 0.35));
  return Math.round(base * SPEED_SCALE[mode]);
}

export function rubberBand(overscrollPx: number, limit = 255): number {
  const sign = Math.sign(overscrollPx);
  const x = Math.abs(overscrollPx);
  return sign * limit * (1 - 1 / ((0.15 * x) / limit + 1));
}

export interface SwipeRelease {
  readonly fromPage: number;
  readonly position: number;
  readonly velocityPxPerSecond: number;
  readonly pageCount: number;
}

const SWIPE_FLICK_PX_PER_SECOND = 5;

export function swipeTargetPage({
  fromPage,
  position,
  velocityPxPerSecond: velocity,
  pageCount,
}: SwipeRelease): number {
  const target =
    Math.abs(velocity) >= SWIPE_FLICK_PX_PER_SECOND
      ? velocity > 0
        ? Math.floor(position) + 1
        : Math.ceil(position) - 1
      : Math.round(position);
  const lower = Math.max(0, fromPage - 1);
  const upper = Math.min(pageCount - 1, fromPage + 1);
  return Math.min(upper, Math.max(lower, target));
}

export function stampRotation(seed: string): number {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return -7 + (Math.abs(hash) % 50) / 10;
}
