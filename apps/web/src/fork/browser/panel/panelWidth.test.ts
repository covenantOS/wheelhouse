import { describe, expect, it } from "vite-plus/test";

import {
  clampPanelWidth,
  PANEL_DEFAULT_WIDTH,
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
} from "./panelWidth.ts";

describe("panel width", () => {
  it("starts at the default width", () => {
    expect(PANEL_DEFAULT_WIDTH).toBe(420);
  });

  it("keeps a dragged width inside the limits", () => {
    expect(clampPanelWidth(100)).toBe(PANEL_MIN_WIDTH);
    expect(clampPanelWidth(4_000)).toBe(PANEL_MAX_WIDTH);
    expect(clampPanelWidth(500)).toBe(500);
  });

  it("falls back to the default for a width that is not a number", () => {
    expect(clampPanelWidth(Number.NaN)).toBe(PANEL_DEFAULT_WIDTH);
  });
});
