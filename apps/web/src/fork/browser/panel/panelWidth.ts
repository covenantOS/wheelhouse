import {
  BROWSER_PANEL_DEFAULT_WIDTH,
  BROWSER_PANEL_MAX_WIDTH,
  BROWSER_PANEL_MIN_WIDTH,
} from "@t3tools/contracts";

/** The panel's width in a fresh window, and the limits the drag handle enforces. */
export const PANEL_DEFAULT_WIDTH = BROWSER_PANEL_DEFAULT_WIDTH;
export const PANEL_MIN_WIDTH = BROWSER_PANEL_MIN_WIDTH;
export const PANEL_MAX_WIDTH = BROWSER_PANEL_MAX_WIDTH;

/** Keeps a dragged width inside the limits the store accepts. */
export function clampPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return PANEL_DEFAULT_WIDTH;
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(width)));
}
