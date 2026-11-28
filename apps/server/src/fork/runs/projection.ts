import type { MissionWorker, RunReceipt, RunSummary, StepRecord } from "@t3tools/contracts";

import type { MissionRunBar, MissionStepView } from "../mission/feedSchema.ts";
import type { MissionRunRecord } from "../mission/MissionRunRegistry.ts";

const stepStatus = (step: StepRecord): MissionStepView["status"] => {
  switch (step.outcome._tag) {
    case "Succeeded":
      return step.outcome.verification === "failed" ? "failed" : "done";
    case "Skipped":
      return "skipped";
    case "Failed":
    case "Refused":
    case "Stopped":
      return "failed";
  }
};

const missionSteps = (
  summary: RunSummary,
  steps: ReadonlyArray<StepRecord>,
): ReadonlyArray<MissionStepView> => {
  const recorded = new Map(steps.map((step) => [step.index, step]));
  return summary.plan.map((planned) => {
    const step = recorded.get(planned.index);
    return {
      runId: summary.runId,
      index: planned.index,
      title: planned.title,
      at: step?.startedAt ?? summary.startedAt,
      status: step ? stepStatus(step) : planned.status,
      beforeThumbnail: step?.beforeThumbnail ?? null,
      afterThumbnail: step?.afterThumbnail ?? null,
    };
  });
};

export function projectMissionRun(
  summary: RunSummary,
  steps: ReadonlyArray<StepRecord>,
  receipt: RunReceipt | null,
): MissionRunRecord {
  const latest = steps.at(-1);
  const usage = summary.usage;
  const worker: MissionWorker = {
    agent: summary.agent,
    label: summary.title,
    machine: summary.machine,
    state: summary.state,
    runId: summary.runId,
    parentRunId: summary.parentRunId,
    step: latest
      ? latest.action.operation
      : (summary.plan.find((entry) => entry.status === "running")?.title ?? null),
    model: usage.length > 0 ? usage.map((entry) => entry.model).join(", ") : null,
    costUsd: usage.every((entry) => entry.providerInstanceId === "pi") ? 0 : null,
    usage: [...usage],
    resumesAt: summary.resumesAt,
    thumbnailPath: latest?.afterThumbnail ?? latest?.beforeThumbnail ?? null,
    pendingAsks: summary.state === "waiting-on-human" ? 1 : 0,
    updatedAt: latest?.finishedAt ?? latest?.startedAt ?? summary.finishedAt ?? summary.startedAt,
  };
  const bar: MissionRunBar = {
    runId: summary.runId,
    parentRunId: summary.parentRunId,
    agent: summary.agent,
    machine: summary.machine,
    title: summary.title,
    state: summary.state,
    startedAt: summary.startedAt,
    finishedAt: summary.finishedAt,
    preludeChanged: summary.preludeChanged,
    prefixTokens: null,
    newTokensPerTurn: null,
    costUsd: worker.costUsd,
  };
  return { worker, bar, steps: missionSteps(summary, steps), receipt };
}
