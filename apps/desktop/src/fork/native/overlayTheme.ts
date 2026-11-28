/**
 * The Carbon Copy values the native lease overlay needs, copied from
 * `apps/web/src/fork/design/tokens.css` (the overlay is a separate OS window and cannot load
 * the stylesheet). `overlayTheme.test.ts` fails when a value here drifts from the stylesheet.
 */

export interface OverlayTokens {
  readonly sheet: string;
  readonly ink: string;
  readonly inkSoft: string;
  readonly hover: string;
  readonly press: string;
  readonly carbon: string;
  readonly carbonGlow: string;
  readonly canary: string;
  readonly stampRed: string;
  readonly canaryInk: string;
}

export const OVERLAY_TOKENS: Readonly<Record<"light" | "dark", OverlayTokens>> = {
  light: {
    sheet: "oklch(1 0 0)",
    ink: "oklch(0.24 0.035 265)",
    inkSoft: "oklch(0.43 0.03 265)",
    hover: "oklch(0.24 0.035 265 / 0.06)",
    press: "oklch(0.24 0.035 265 / 0.1)",
    carbon: "oklch(0.47 0.21 268)",
    carbonGlow: "oklch(0.55 0.22 268 / 0.28)",
    canary: "oklch(0.91 0.14 98)",
    stampRed: "oklch(0.53 0.2 27)",
    canaryInk: "oklch(0.33 0.07 85)",
  },
  dark: {
    sheet: "oklch(0.235 0.02 268)",
    ink: "oklch(0.94 0.01 265)",
    inkSoft: "oklch(0.8 0.018 265)",
    hover: "oklch(1 0 0 / 0.06)",
    press: "oklch(1 0 0 / 0.1)",
    carbon: "oklch(0.72 0.15 268)",
    carbonGlow: "oklch(0.7 0.17 268 / 0.34)",
    canary: "oklch(0.86 0.15 98)",
    stampRed: "oklch(0.68 0.18 27)",
    canaryInk: "oklch(0.25 0.06 85)",
  },
};

export const OVERLAY_TOKEN_CSS_NAMES: Readonly<Record<keyof OverlayTokens, string>> = {
  sheet: "--wh-sheet",
  ink: "--wh-ink",
  inkSoft: "--wh-ink-soft",
  hover: "--wh-hover",
  press: "--wh-press",
  carbon: "--wh-carbon",
  carbonGlow: "--wh-carbon-glow",
  canary: "--wh-canary",
  stampRed: "--wh-stamp-red",
  canaryInk: "--wh-canary-ink",
};

export const overlayRootCss = (tokens: OverlayTokens): string =>
  (Object.keys(OVERLAY_TOKEN_CSS_NAMES) as Array<keyof OverlayTokens>)
    .map((key) => `${OVERLAY_TOKEN_CSS_NAMES[key]}:${tokens[key]}`)
    .join(";");
