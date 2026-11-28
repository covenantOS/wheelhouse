/**
 * Frames of a secret-bearing page are released untouched or withheld whole: broker-filled fields
 * are masked at the source, so nothing here paints geometry. A frame is withheld inside a fill
 * window and inside any reveal window the page logged.
 */
import * as Schema from "effect/Schema";

export class FrameWithheld extends Schema.TaggedError<FrameWithheld>()("FrameWithheld", {
  message: Schema.String,
}) {}

/** One stretch of wall-clock ms in which at least one marked field rendered legibly. */
export interface RevealWindow {
  readonly start: number;
  readonly end: number | null;
}

const REVEAL_SLACK_MS = 300;

export const screencastFrameTimeMs = (params: Record<string, unknown>): number | null => {
  const seconds = (params["metadata"] as { timestamp?: unknown } | undefined)?.timestamp;
  return typeof seconds === "number" && Number.isFinite(seconds) ? seconds * 1_000 : null;
};

/**
 * True when a moment `atMs` (null: unknown) may fall inside an unmasked stretch. An unknown
 * moment is unprovable whenever any window exists.
 */
export const revealExposes = (
  windows: ReadonlyArray<RevealWindow>,
  atMs: number | null,
): boolean => {
  if (atMs === null) return windows.length > 0;
  return windows.some(
    (window) =>
      atMs >= window.start - REVEAL_SLACK_MS &&
      (window.end === null || atMs <= window.end + REVEAL_SLACK_MS),
  );
};

/** True when any unmasked stretch overlaps the bracket an image was captured inside. */
export const revealOverlaps = (
  windows: ReadonlyArray<RevealWindow>,
  fromMs: number,
  toMs: number,
): boolean =>
  windows.some(
    (window) =>
      (window.end ?? Number.POSITIVE_INFINITY) >= fromMs - REVEAL_SLACK_MS &&
      window.start <= toMs + REVEAL_SLACK_MS,
  );
