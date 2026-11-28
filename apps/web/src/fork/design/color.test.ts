import { describe, expect, it } from "vite-plus/test";

import {
  PAPER_PRESETS,
  contrastRatio,
  hexToRgb,
  oklchToHex,
  rgbToOklch,
  spaceTint,
  type ThemeName,
} from "./color";

const themes: ThemeName[] = ["light", "dark"];
const userColors = [
  "#5865d8",
  "#b26a22",
  "#b34f6d",
  "#258268",
  "#2785a3",
  "#ff0000",
  "#00ff00",
  "#000000",
  "#ffffff",
];

describe("oklch conversion", () => {
  it("round-trips sRGB colors", () => {
    for (const hex of ["#5865d8", "#c9a400", "#1e7f4e", "#808080"]) {
      expect(oklchToHex(rgbToOklch(hexToRgb(hex)))).toBe(hex);
    }
  });

  it("maps white and black to the ends of the lightness axis", () => {
    expect(rgbToOklch(hexToRgb("#ffffff")).l).toBeCloseTo(1, 3);
    expect(rgbToOklch(hexToRgb("#000000")).l).toBeCloseTo(0, 3);
  });
});

describe("space tints", () => {
  it("keeps frame ink at 4.5:1 or better for every preset and user color in both themes", () => {
    for (const theme of themes) {
      for (const hex of [...PAPER_PRESETS.map((preset) => preset.hex), ...userColors]) {
        const tint = spaceTint(hex, theme);
        expect(contrastRatio(tint.ink, tint.frame), `${theme} ${hex} ink`).toBeGreaterThanOrEqual(
          7,
        );
        expect(
          contrastRatio(tint.inkSoft, tint.frame),
          `${theme} ${hex} soft`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(tint.ink, tint.frameDeep),
          `${theme} ${hex} selected`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(tint.inkSoft, tint.frameLow),
          `${theme} ${hex} soft low`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps the selected row visibly distinct from the frame", () => {
    for (const theme of themes) {
      for (const preset of PAPER_PRESETS) {
        const tint = spaceTint(preset.hex, theme);
        expect(contrastRatio(tint.frame, tint.frameDeep), `${theme} ${preset.id}`).toBeGreaterThan(
          1.12,
        );
      }
    }
  });

  it("picks an accent label color that reads on the accent", () => {
    for (const theme of themes) {
      for (const hex of [...PAPER_PRESETS.map((preset) => preset.hex), ...userColors]) {
        const tint = spaceTint(hex, theme);
        expect(
          contrastRatio(tint.accent, tint.accentInk),
          `${theme} ${hex}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
