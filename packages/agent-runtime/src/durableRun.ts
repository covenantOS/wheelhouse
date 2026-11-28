import * as DateTime from "effect/DateTime";

import type {
  BrowserTabSleepState,
  BrowserUrl,
  JsonValue,
  RunCheckpoint,
  RunSummary,
  StepRecord,
} from "@t3tools/contracts";

export type DurableCheckpoint = RunCheckpoint & {
  readonly navigation: BrowserTabSleepState | null;
  readonly leaseOwner: string;
};

export function checkpointAfterStep(
  summary: RunSummary,
  previous: RunCheckpoint | null,
  step: StepRecord,
  url: BrowserUrl | null,
): RunCheckpoint {
  return {
    runId: summary.runId,
    planCursor: step.index + 1,
    variables: { ...previous?.variables } as Readonly<Record<string, JsonValue>>,
    url,
    lastPageMapHash: previous?.lastPageMapHash ?? null,
    savedAt: DateTime.formatIso(DateTime.nowUnsafe()),
  };
}

export type ResumeDecision =
  | { readonly _tag: "Resume"; readonly cursor: number }
  | { readonly _tag: "Changed"; readonly cursor: number }
  | { readonly _tag: "Complete"; readonly cursor: number };

export async function resumeDecision(
  checkpoint: RunCheckpoint,
  verifyLastPostcondition: () => Promise<boolean>,
  totalSteps?: number,
): Promise<ResumeDecision> {
  if (!(await verifyLastPostcondition())) {
    return { _tag: "Changed", cursor: checkpoint.planCursor };
  }
  return totalSteps !== undefined && checkpoint.planCursor >= totalSteps
    ? { _tag: "Complete", cursor: checkpoint.planCursor }
    : { _tag: "Resume", cursor: checkpoint.planCursor };
}
