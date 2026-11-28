import type {
  EnvironmentId,
  OrchestratorMcpDelegateTaskResult,
  WheelhouseMachine,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type { OrchestratorMcpServiceShape } from "../../mcp/OrchestratorMcpService.ts";
import type { PersonaBindings } from "./exposure.ts";
import {
  rateLimited,
  WorkerFailure,
  type WorkerOutcome,
  type WorkerPort,
  type WorkerSpec,
} from "./ports.ts";
import { composeChildPrompt, type PreludeGuard } from "./promptLayout.ts";

const POLL_START_MS = 1_000;
const POLL_MAX_MS = 5_000;
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
const RATE_LIMIT = /\b429\b|rate.?limit|too many requests|retry-after/i;

/**
 * What decides whether a child's checks passed. The run store is the independent
 * source; until it lands the default counts nothing as verified.
 */
export interface VerificationSource {
  readonly independent: boolean;
  readonly counts: (input: {
    readonly threadId: string | null;
    readonly runId: string;
  }) => Effect.Effect<WorkerOutcome["verification"]>;
}

export const unverifiedSource: VerificationSource = {
  independent: false,
  counts: () => Effect.succeed({ passed: 0, failed: 0, unchecked: 0 }),
};

const retryAfterMs = (text: string): number => {
  const match = /retry-after[^0-9]{0,8}(\d+(?:\.\d+)?)/i.exec(text);
  return match === null ? 30_000 : Math.round(Number(match[1]) * 1_000);
};

export interface ThreadWorkerOptions {
  readonly machine: WheelhouseMachine;
  readonly scope: McpInvocationContext.McpInvocationScope;
  readonly orchestrator: OrchestratorMcpServiceShape;
  readonly bindings: PersonaBindings;
  readonly guard: PreludeGuard;
  readonly verification: VerificationSource;
  /** Set for the Lewis lane: the linked environment children run in. */
  readonly environmentId?: EnvironmentId | undefined;
  readonly now: Effect.Effect<number>;
}

const failureDetail = (error: { readonly message?: string } | unknown): string =>
  typeof error === "object" && error !== null && "message" in error
    ? String((error as { message: unknown }).message)
    : String(error);

/**
 * Starts each child as a T3 thread under the calling thread (`delegateTask`), so it shows in the
 * thread list and inherits nothing but the prompt. The first user message is the persona's
 * byte-identical prelude plus the per-child brief (2.2 rule 6). The caller's own `delegateTask`
 * rules apply: the caller needs an active run, and a child can never exceed the parent's mode.
 */
export function makeThreadWorkerPort(options: ThreadWorkerOptions): WorkerPort {
  const taskIds = new Map<string, string>();

  const run: WorkerPort["run"] = Effect.fn("ThreadWorker.run")(function* (spec, report) {
    const startedAt = yield* options.now;
    const task = composeChildPrompt(spec.prelude, spec.brief, { tabId: spec.tabId });
    const model = spec.model;
    const started: OrchestratorMcpDelegateTaskResult = yield* options.orchestrator
      .delegateTask(options.scope, {
        task,
        title: spec.label.slice(0, 200),
        role: "general",
        mode: "async",
        isolation: "shared",
        clientRequestId: spec.runId,
        target: {
          ...(model !== null && model._tag === "Model"
            ? { providerInstanceId: model.providerInstanceId, model: model.model }
            : {}),
          ...(options.environmentId === undefined ? {} : { environmentId: options.environmentId }),
        },
      })
      .pipe(
        Effect.mapError((error) => {
          const detail = failureDetail(error);
          return RATE_LIMIT.test(detail)
            ? rateLimited(retryAfterMs(detail), detail)
            : new WorkerFailure({ reason: "unavailable", detail, retryAfterMs: null });
        }),
      );
    taskIds.set(spec.runId, started.taskId);
    const threadId = started.childThreadId;
    if (threadId !== null) {
      options.bindings.bind(threadId, spec.persona);
      options.guard.observe(threadId, spec.prelude.hash);
    }
    yield* report({
      state: "working",
      step: "Started",
      model: started.executedModel ?? started.model ?? null,
    });

    let delay = POLL_START_MS;
    let last: OrchestratorMcpDelegateTaskResult = started;
    while (!TERMINAL.has(last.status)) {
      yield* Effect.sleep(Duration.millis(delay));
      delay = Math.min(POLL_MAX_MS, delay * 2);
      last = yield* options.orchestrator.taskStatus(options.scope, started.taskId).pipe(
        Effect.mapError(
          (error) =>
            new WorkerFailure({
              reason: "unavailable",
              detail: failureDetail(error),
              retryAfterMs: null,
            }),
        ),
      );
      yield* report({
        state:
          last.hasPendingQuestion || last.pendingApproval !== null ? "waiting-on-human" : "working",
        step: last.summary ?? `Task is ${last.status}`,
        pendingAsks: (last.hasPendingQuestion ? 1 : 0) + (last.pendingApproval === null ? 0 : 1),
      });
    }
    const text = last.latestTerminalSummary ?? last.summary ?? "";
    if (last.status === "failed" && RATE_LIMIT.test(text)) {
      return yield* rateLimited(retryAfterMs(text), text);
    }
    const verification = yield* options.verification.counts({
      threadId,
      runId: spec.runId,
    });
    const finishedAt = yield* options.now;
    if (threadId !== null) options.bindings.unbind(threadId);
    return {
      status:
        last.status === "completed" ? "finished" : last.status === "failed" ? "failed" : "stopped",
      text,
      verification,
      usage: [],
      costUsd: null,
      durationMs: Math.max(0, finishedAt - startedAt),
      threadId,
    } satisfies WorkerOutcome;
  });

  const cancel: WorkerPort["cancel"] = (spec: WorkerSpec) => {
    const taskId = taskIds.get(spec.runId);
    if (taskId === undefined) return Effect.void;
    return options.orchestrator
      .cancelTask(options.scope, { taskId: taskId as never })
      .pipe(Effect.ignore);
  };

  return { machine: options.machine, run, cancel };
}
