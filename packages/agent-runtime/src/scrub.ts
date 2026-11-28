import type { RunSummary, StepRecord } from "@t3tools/contracts";

export interface ScrubPosition {
  readonly stepNumber: number;
  readonly step: StepRecord | null;
  readonly screenshotPath: string | null;
  readonly state: RunSummary["state"];
}

export function scrubToStep(
  summary: RunSummary,
  steps: ReadonlyArray<StepRecord>,
  stepNumber: number,
): ScrubPosition {
  const ordered = [...steps].toSorted((left, right) => left.index - right.index);
  const requested = Math.max(1, Math.min(Math.round(stepNumber), Math.max(1, ordered.length)));
  const exact = ordered.find((step) => step.index === requested - 1);
  const step = exact ?? ordered.filter((entry) => entry.index < requested).at(-1) ?? null;
  return {
    stepNumber: step ? step.index + 1 : requested,
    step,
    screenshotPath: step?.afterThumbnail ?? step?.beforeThumbnail ?? null,
    state: summary.state,
  };
}
