import type { RunReceipt, RunSummary, StepRecord } from "@t3tools/contracts";

export interface FlowSopDraftInput {
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly team: string;
  readonly tags: ReadonlyArray<string>;
  readonly links: ReadonlyArray<{ readonly label: string; readonly url: string }>;
}

export function sopDraftFromRun(
  summary: RunSummary,
  receipt: RunReceipt,
  steps: ReadonlyArray<StepRecord>,
): FlowSopDraftInput {
  const ordered = [...steps].toSorted((left, right) => left.index - right.index);
  const body = ordered
    .map(
      (step) =>
        `${step.index + 1}. ${step.action.operation}. ${step.action.preview?.summary ?? step.action.toolName}.`,
    )
    .join("\n");
  return {
    title: summary.title.slice(0, 300),
    summary: `${receipt.verification.passed} verified steps, ${receipt.writes.length} writes. Created from run ${receipt.runId}.`,
    body,
    team: "apps",
    tags: ["wheelhouse", "run-receipt"],
    links: receipt.links.map((url) => ({ label: new URL(url).hostname, url })),
  };
}
