export interface Oklch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export type ThemeName = "light" | "dark";

export interface PaperPreset {
  readonly id: string;
  readonly name: string;
  readonly hex: string;
}

export const PAPER_PRESETS: readonly PaperPreset[] = [
  { id: "canary", name: "Canary", hex: "#c9a400" },
  { id: "pink", name: "Pink", hex: "#d4577c" },
  { id: "goldenrod", name: "Goldenrod", hex: "#d18a1c" },
  { id: "green", name: "Green", hex: "#2f9a62" },
  { id: "blue", name: "Blue", hex: "#3d78c9" },
  { id: "carbon", name: "Carbon", hex: "#4152d6" },
  { id: "graphite", name: "Graphite", hex: "#6b7080" },
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function srgbToLinear(channel: number) {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(channel: number) {
  return channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
}

export function hexToRgb(hex: string): Rgb {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match?.[1]) throw new Error(`Expected a #rrggbb color, got ${hex}`);
  const value = Number.parseInt(match[1], 16);
  return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255 };
}

function rgbToHex({ r, g, b }: Rgb): string {
  const part = (channel: number) =>
    Math.round(clamp(channel, 0, 1) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${part(r)}${part(g)}${part(b)}`;
}

export function rgbToOklch({ r, g, b }: Rgb): Oklch {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const c = Math.hypot(A, B);
  const h = c < 1e-6 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return { l: L, c, h };
}

function oklchToLinear({ l, c, h }: Oklch) {
  const radians = (h * Math.PI) / 180;
  const A = c * Math.cos(radians);
  const B = c * Math.sin(radians);
  const lp = (l + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const mp = (l - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const sp = (l - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: 4.0767416621 * lp - 3.3077115913 * mp + 0.2309699292 * sp,
    g: -1.2684380046 * lp + 2.6097574011 * mp - 0.3413193965 * sp,
    b: -0.0041960863 * lp - 0.7034186147 * mp + 1.707614701 * sp,
  };
}

function inGamut({ r, g, b }: Rgb) {
  const epsilon = 1e-4;
  return [r, g, b].every((channel) => channel >= -epsilon && channel <= 1 + epsilon);
}

function oklchToRgb(color: Oklch): Rgb {
  let low = 0;
  let high = color.c;
  let linear = oklchToLinear(color);
  if (!inGamut(linear)) {
    for (let step = 0; step < 24; step += 1) {
      const mid = (low + high) / 2;
      const candidate = oklchToLinear({ ...color, c: mid });
      if (inGamut(candidate)) low = mid;
      else high = mid;
    }
    linear = oklchToLinear({ ...color, c: low });
  }
  return {
    r: linearToSrgb(clamp(linear.r, 0, 1)),
    g: linearToSrgb(clamp(linear.g, 0, 1)),
    b: linearToSrgb(clamp(linear.b, 0, 1)),
  };
}

export function oklchToHex(color: Oklch): string {
  return rgbToHex(oklchToRgb(color));
}

function relativeLuminance(color: Rgb): number {
  return (
    0.2126 * srgbToLinear(color.r) + 0.7152 * srgbToLinear(color.g) + 0.0722 * srgbToLinear(color.b)
  );
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(hexToRgb(a));
  const lb = relativeLuminance(hexToRgb(b));
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export interface SpaceTint {
  readonly frame: string;
  readonly frameLow: string;
  readonly frameDeep: string;
  readonly frameEdge: string;
  readonly ink: string;
  readonly inkSoft: string;
  readonly inkFaint: string;
  readonly accent: string;
  readonly accentInk: string;
}

const TINT_RECIPES = {
  light: {
    frame: { l: 0.925, cMax: 0.09, cScale: 0.6 },
    frameLow: { l: 0.955, cMax: 0.05, cScale: 0.35 },
    frameDeep: { l: 0.875, cMax: 0.1, cScale: 0.7 },
    frameEdge: { l: 0.83, cMax: 0.11, cScale: 0.75 },
    ink: { l: 0.24, cMax: 0.055, cScale: 0.35 },
    inkSoft: { l: 0.4, cMax: 0.08, cScale: 0.45 },
    inkFaint: { l: 0.48, cMax: 0.08, cScale: 0.45 },
    accent: { l: 0.52, cMax: 0.2, cScale: 1 },
  },
  dark: {
    frame: { l: 0.205, cMax: 0.05, cScale: 0.32 },
    frameLow: { l: 0.235, cMax: 0.038, cScale: 0.25 },
    frameDeep: { l: 0.265, cMax: 0.055, cScale: 0.36 },
    frameEdge: { l: 0.31, cMax: 0.06, cScale: 0.38 },
    ink: { l: 0.94, cMax: 0.015, cScale: 0.1 },
    inkSoft: { l: 0.8, cMax: 0.03, cScale: 0.2 },
    inkFaint: { l: 0.7, cMax: 0.035, cScale: 0.22 },
    accent: { l: 0.74, cMax: 0.15, cScale: 0.9 },
  },
} as const;

export function spaceTint(spaceHex: string, theme: ThemeName): SpaceTint {
  const base = rgbToOklch(hexToRgb(spaceHex));
  const recipe = TINT_RECIPES[theme];
  const make = (step: { l: number; cMax: number; cScale: number }) =>
    oklchToHex({ l: step.l, c: Math.min(step.cMax, base.c * step.cScale), h: base.h });
  const accent = make(recipe.accent);
  const accentInk =
    contrastRatio(accent, "#ffffff") >= 4.5
      ? "#ffffff"
      : oklchToHex({ l: 0.2, c: Math.min(0.04, base.c * 0.3), h: base.h });
  return {
    frame: make(recipe.frame),
    frameLow: make(recipe.frameLow),
    frameDeep: make(recipe.frameDeep),
    frameEdge: make(recipe.frameEdge),
    ink: make(recipe.ink),
    inkSoft: make(recipe.inkSoft),
    inkFaint: make(recipe.inkFaint),
    accent,
    accentInk,
  };
}
