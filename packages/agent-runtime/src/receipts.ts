import type {
  BrowserUrl,
  ModelUsage,
  RunReceipt,
  RunSummary,
  StepRecord,
} from "@t3tools/contracts";
import { riskRank } from "@t3tools/contracts";

export function aggregateUsage(steps: ReadonlyArray<StepRecord>): ReadonlyArray<ModelUsage> {
  const byModel = new Map<string, ModelUsage>();
  for (const step of steps) {
    const raw = step.action.argsRedacted.modelUsage;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const usage = raw as Partial<ModelUsage>;
    if (typeof usage.providerInstanceId !== "string" || typeof usage.model !== "string") continue;
    const key = `${usage.providerInstanceId}\u0000${usage.model}`;
    const previous = byModel.get(key);
    byModel.set(key, {
      providerInstanceId: usage.providerInstanceId,
      model: usage.model,
      inputTokens: (previous?.inputTokens ?? 0) + (usage.inputTokens ?? 0),
      cachedInputTokens: (previous?.cachedInputTokens ?? 0) + (usage.cachedInputTokens ?? 0),
      outputTokens: (previous?.outputTokens ?? 0) + (usage.outputTokens ?? 0),
      calls: (previous?.calls ?? 0) + (usage.calls ?? 1),
      ceilingHitRate: null,
    });
  }
  return [...byModel.values()].map((usage) => ({
    ...usage,
    ceilingHitRate: usage.inputTokens === 0 ? 0 : usage.cachedInputTokens / usage.inputTokens,
  }));
}

export function makeRunReceipt(input: {
  readonly summary: RunSummary;
  readonly steps: ReadonlyArray<StepRecord>;
  readonly manualCorrections?: ReadonlyArray<string>;
}): RunReceipt {
  const succeeded = input.steps.filter((step) => step.outcome._tag === "Succeeded");
  const writes = succeeded.filter((step) => riskRank(step.action.risk) >= riskRank("submit"));
  const allPassed =
    input.steps.length > 0 &&
    input.steps.every(
      (step) => step.outcome._tag === "Succeeded" && step.outcome.verification === "passed",
    );
  const lastFinished = input.steps
    .map((step) => step.finishedAt)
    .filter((at): at is string => at !== null)
    .toSorted()
    .at(-1);
  return {
    runId: input.summary.runId,
    writes: writes.map((step) => ({
      stepId: step.action.stepId,
      risk: step.action.risk,
      reversibility: step.action.reversibility,
      summary: step.action.preview?.summary ?? `${step.action.toolName}: ${step.action.operation}`,
      before: step.undo?._tag === "FormValues" ? step.beforeThumbnail : step.beforeThumbnail,
      after: step.afterThumbnail,
      undoable: step.undo !== null && step.action.reversibility !== "irreversible",
    })),
    screenshots: input.steps.flatMap((step) =>
      [step.beforeThumbnail, step.afterThumbnail].filter((path): path is string => path !== null),
    ),
    links: [
      ...new Set(
        input.steps.flatMap((step) =>
          step.action.target._tag === "Tab" && step.action.target.origin !== null
            ? [step.action.target.origin as BrowserUrl]
            : [],
        ),
      ),
    ],
    verification: {
      passed: input.steps.filter(
        (step) => step.outcome._tag === "Succeeded" && step.outcome.verification === "passed",
      ).length,
      failed: input.steps.filter(
        (step) =>
          step.outcome._tag === "Failed" ||
          (step.outcome._tag === "Succeeded" && step.outcome.verification === "failed"),
      ).length,
      unchecked: input.steps.filter(
        (step) => step.outcome._tag === "Succeeded" && step.outcome.verification === "unchecked",
      ).length,
    },
    usage: aggregateUsage(input.steps),
    durationMs: Math.max(
      0,
      Date.parse(input.summary.finishedAt ?? lastFinished ?? input.summary.startedAt) -
        Date.parse(input.summary.startedAt),
    ),
    manualCorrections: [...(input.manualCorrections ?? [])],
    canMakeReplay: input.summary.state === "finished" && allPassed,
    canMakeSop: input.summary.state === "finished" && allPassed,
  };
}
