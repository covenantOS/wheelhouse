import {
  type OrchestrationV2ThreadShell,
  type OrchestratorMcpThreadListItem,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { OrchestratorV2Error } from "../../orchestration-v2/Orchestrator.ts";
import { isSnoozed } from "../../orchestration-v2/ThreadSettlementService.ts";
import {
  ThreadManagementService,
  type ThreadManagementError,
} from "../../orchestration-v2/ThreadManagementService.ts";

export const localThreadListItem = (
  shell: OrchestrationV2ThreadShell,
  nowMs: number,
): OrchestratorMcpThreadListItem => {
  const settled = shell.settledOverride === "settled";
  const snoozed = isSnoozed(shell, nowMs);
  const status =
    shell.activityRunStatus ??
    (shell.status !== "failed" && backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
      ? "waiting"
      : shell.status);
  return {
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    createdBy: shell.createdBy,
    creationSource: shell.creationSource,
    status,
    latestRunId: shell.latestRunId,
    providerInstanceId: shell.modelSelection.instanceId,
    model: shell.modelSelection.model,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
    linkedPullRequest: shell.linkedPullRequest ?? null,
    settled,
    settledAt: settled && shell.settledAt !== null ? DateTime.formatIso(shell.settledAt) : null,
    snoozed,
    snoozedUntil:
      snoozed && shell.snoozedUntil != null ? DateTime.formatIso(shell.snoozedUntil) : null,
    pinned: shell.pinnedAt != null,
    blockedOnThreadWait: shell.blockedOnThreadWait === true,
    pendingBackgroundTasks: (shell.pendingBackgroundTasks ?? []).map((task) => ({
      taskId: task.taskId,
      kind: task.kind,
      ...(task.description === undefined ? {} : { description: task.description }),
      ...(task.awaited === undefined ? {} : { awaited: task.awaited }),
      ...(task.kind === "subagent" && task.childThreadId !== undefined
        ? { childThreadId: task.childThreadId }
        : {}),
    })),
    parentThreadId: shell.lineage.parentThreadId,
    relationshipToParent: shell.lineage.relationshipToParent,
    ...(shell.delegatedFrom == null ? {} : { delegatedFrom: shell.delegatedFrom }),
    itemCount: shell.visibleItemCount,
    createdAt: DateTime.formatIso(shell.createdAt),
    updatedAt: DateTime.formatIso(shell.updatedAt),
  };
};

export class LocalThreadList extends Context.Service<
  LocalThreadList,
  {
    readonly list: (input: {
      readonly limit: number;
      readonly includeSubagents: boolean;
    }) => Effect.Effect<
      ReadonlyArray<OrchestratorMcpThreadListItem>,
      ThreadManagementError | OrchestratorV2Error
    >;
  }
>()("t3/fork/mission/LocalThreadList") {}

export const layer = Layer.effect(
  LocalThreadList,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    return LocalThreadList.of({
      list: Effect.fn("LocalThreadList.list")(function* (input) {
        const entries = yield* threads.listProjectThreads({
          includeSubagents: input.includeSubagents,
        });
        const selected = entries.slice(0, Math.max(0, input.limit));
        const read = yield* threads.readShellSnapshot({
          location: "active",
          threadIds: selected.map((entry) => entry.id),
        });
        const snapshot = yield* read;
        const shells = new Map(snapshot.threads.map((shell) => [shell.id, shell]));
        const nowMs = yield* Clock.currentTimeMillis;
        return selected.flatMap((entry) => {
          const shell = shells.get(entry.id);
          return shell === undefined ? [] : [localThreadListItem(shell, nowMs)];
        });
      }),
    });
  }),
);
