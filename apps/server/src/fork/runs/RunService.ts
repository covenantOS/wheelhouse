import {
  AgentRunId,
  type ActionTarget,
  type AgentAction,
  type EnvironmentId,
  type PlanStep,
  type Postcondition,
  type ReplayScript,
  type ReplayScriptId,
  type RunCheckpoint,
  type RunReceipt,
  type RunState,
  type RunSummary,
  type SiteManualEdit,
  type StepRecord,
  type WheelhouseMachine,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { checkpointAfterStep } from "../../../../../packages/agent-runtime/src/durableRun.ts";
import {
  findReplay,
  type ReplayMatch,
} from "../../../../../packages/agent-runtime/src/findReplay.ts";
import type { SiteManual } from "../../../../../packages/agent-runtime/src/manual.ts";
import { makeRunReceipt } from "../../../../../packages/agent-runtime/src/receipts.ts";
import {
  makeReplayScript,
  replayScript as runReplayScript,
  type ReplayAdapter,
  type ReplayOutcome,
} from "../../../../../packages/agent-runtime/src/replay.ts";
import {
  scrubToStep,
  type ScrubPosition,
} from "../../../../../packages/agent-runtime/src/scrub.ts";
import {
  sopDraftFromRun,
  type FlowSopDraftInput,
} from "../../../../../packages/agent-runtime/src/sop.ts";
import {
  ActionPipeline,
  type ActionRunOptions,
  type UndoAdapter,
} from "../actions/ActionPipeline.ts";
import { ApprovalLedger } from "../actions/ApprovalLedger.ts";
import { browserToolFailure, type BrowserToolFailure } from "../browser/agents/errors.ts";
import type { AgentCaller, Authorized } from "../browser/agents/AgentControl.ts";
import { MissionRunRegistry } from "../mission/MissionRunRegistry.ts";
import { projectMissionRun } from "./projection.ts";
import { RunStore } from "./RunStore.ts";

export interface RunStartInput {
  readonly runId?: AgentRunId;
  readonly parentRunId?: AgentRunId | null;
  readonly title: string;
  readonly agent: RunSummary["agent"];
  readonly personaId?: RunSummary["personaId"];
  readonly machine: WheelhouseMachine;
  readonly environmentId: EnvironmentId;
  readonly threadId?: RunSummary["threadId"];
  readonly declaredOrigins: RunSummary["declaredOrigins"];
  readonly plan?: ReadonlyArray<{
    readonly title: string;
    readonly target: ActionTarget;
    readonly postcondition: Postcondition | null;
  }>;
}

export type RunControl = "pause" | "resume" | "step" | "skip";

export class RunService extends Context.Service<
  RunService,
  {
    readonly start: (input: RunStartInput) => Effect.Effect<RunSummary, BrowserToolFailure>;
    readonly list: Effect.Effect<ReadonlyArray<RunSummary>, BrowserToolFailure>;
    readonly get: (runId: AgentRunId) => Effect.Effect<RunSummary | null, BrowserToolFailure>;
    readonly steps: (
      runId: AgentRunId,
    ) => Effect.Effect<ReadonlyArray<StepRecord>, BrowserToolFailure>;
    readonly receipt: (runId: AgentRunId) => Effect.Effect<RunReceipt | null, BrowserToolFailure>;
    readonly checkpoint: (
      runId: AgentRunId,
    ) => Effect.Effect<RunCheckpoint | null, BrowserToolFailure>;
    readonly scrub: (
      runId: AgentRunId,
      stepNumber: number,
    ) => Effect.Effect<ScrubPosition | null, BrowserToolFailure>;
    readonly setPlan: (
      runId: AgentRunId,
      plan: ReadonlyArray<Pick<PlanStep, "title" | "target" | "postcondition">>,
      preludeHash?: string | null,
    ) => Effect.Effect<RunSummary | null, BrowserToolFailure>;
    readonly runAction: <A, E, R>(
      caller: AgentCaller,
      action: AgentAction,
      execute: (authorized: Authorized, action: AgentAction) => Effect.Effect<A, E, R>,
      options?: ActionRunOptions<A, E, R>,
    ) => Effect.Effect<StepRecord, E | BrowserToolFailure, R>;
    readonly appendStep: (
      runId: AgentRunId,
      step: StepRecord,
    ) => Effect.Effect<void, BrowserToolFailure>;
    readonly finish: (
      runId: AgentRunId,
      state: Extract<RunState, "finished" | "failed" | "stopped">,
    ) => Effect.Effect<RunReceipt | null, BrowserToolFailure>;
    readonly control: (
      runId: AgentRunId,
      control: RunControl,
    ) => Effect.Effect<boolean, BrowserToolFailure>;
    readonly undo: <A, E, R>(
      caller: AgentCaller,
      stepId: AgentAction["stepId"],
      adapter: UndoAdapter<A, E, R>,
      options?: ActionRunOptions<A, E, R>,
    ) => Effect.Effect<boolean, E | BrowserToolFailure, R>;
    readonly makeReplay: (
      runId: AgentRunId,
    ) => Effect.Effect<ReplayScript | null, BrowserToolFailure>;
    readonly findReplay: (
      origin: string,
      intent: string,
      slots?: Readonly<Record<string, string>>,
    ) => Effect.Effect<ReplayMatch | null, BrowserToolFailure>;
    readonly replay: (
      scriptId: ReplayScriptId,
      slots: Readonly<Record<string, string>>,
      adapter: ReplayAdapter,
    ) => Effect.Effect<ReplayOutcome, BrowserToolFailure>;
    readonly editManual: (edit: SiteManualEdit) => Effect.Effect<void, BrowserToolFailure>;
    readonly manual: (
      origin: SiteManual["origin"],
    ) => Effect.Effect<SiteManual, BrowserToolFailure>;
    readonly scripts: Effect.Effect<ReadonlyArray<ReplayScript>, BrowserToolFailure>;
    readonly getScript: (
      scriptId: ReplayScriptId,
    ) => Effect.Effect<ReplayScript | null, BrowserToolFailure>;
    readonly draftSop: (runId: AgentRunId) => Effect.Effect<unknown, BrowserToolFailure>;
  }
>()("t3/fork/runs/RunService") {}

const unavailable = (error: unknown) =>
  browserToolFailure("browser_unavailable", error instanceof Error ? error.message : String(error));

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const planOf = (input: RunStartInput): ReadonlyArray<PlanStep> =>
  (input.plan ?? []).map((step, index) => ({
    index,
    title: step.title,
    target: step.target,
    postcondition: step.postcondition,
    status: "pending",
    verification: "unchecked",
  }));

export const make = Effect.gen(function* () {
  const store = yield* RunStore;
  const pipeline = yield* ActionPipeline;
  const ledger = yield* ApprovalLedger;
  const mission = yield* MissionRunRegistry;
  const reportedUsage = new Map<string, { input: number; cached: number; output: number }>();

  const current = (runId: AgentRunId) =>
    store.getRun(runId).pipe(
      Effect.mapError(unavailable),
      Effect.filterOrFail(
        (summary): summary is RunSummary => summary !== null,
        () => browserToolFailure("invalid_request", `Unknown run: ${runId}`),
      ),
    );

  const publish = Effect.fn("RunService.publish")(function* (summary: RunSummary) {
    const steps = yield* store.steps(summary.runId).pipe(Effect.mapError(unavailable));
    const receipt = yield* store.receipt(summary.runId).pipe(Effect.mapError(unavailable));
    yield* mission.publish(projectMissionRun(summary, steps, receipt));
    const at = yield* Clock.currentTimeMillis;
    yield* Effect.forEach(summary.usage, (usage) => {
      const key = `${summary.runId}\u0000${usage.model}`;
      const previous = reportedUsage.get(key) ?? { input: 0, cached: 0, output: 0 };
      const next = {
        input: Math.max(previous.input, usage.inputTokens),
        cached: Math.max(previous.cached, usage.cachedInputTokens),
        output: Math.max(previous.output, usage.outputTokens),
      };
      reportedUsage.set(key, next);
      const inputTokens = next.input - previous.input;
      const cachedInputTokens = next.cached - previous.cached;
      const outputTokens = next.output - previous.output;
      return inputTokens + cachedInputTokens + outputTokens === 0
        ? Effect.void
        : mission.recordUsage({
            model: usage.model,
            inputTokens,
            cachedInputTokens,
            outputTokens,
            at,
          });
    });
  });

  const save = (summary: RunSummary) =>
    store.putRun(summary).pipe(
      Effect.mapError(unavailable),
      Effect.tap(() => publish(summary)),
      Effect.as(summary),
    );

  const correctionsFor = (summary: RunSummary) =>
    Effect.forEach(summary.declaredOrigins, (origin) =>
      store.manual(origin).pipe(Effect.mapError(unavailable)),
    ).pipe(
      Effect.map((manuals) =>
        manuals.flatMap((manual) =>
          manual.edits
            .filter((edit) => edit.sourceRunId === summary.runId)
            .map((edit) => edit.text.slice(0, 512)),
        ),
      ),
    );

  const buildReceipt = Effect.fn("RunService.buildReceipt")(function* (summary: RunSummary) {
    const steps = yield* store.steps(summary.runId).pipe(Effect.mapError(unavailable));
    const manualCorrections = yield* correctionsFor(summary);
    return makeRunReceipt({ summary, steps, manualCorrections });
  });

  const appendStep = Effect.fn("RunService.appendStep")(function* (
    runId: AgentRunId,
    step: StepRecord,
  ) {
    const previousSteps = yield* store.steps(runId).pipe(Effect.mapError(unavailable));
    const previous = previousSteps.find((entry) => entry.action.stepId === step.action.stepId);
    const index =
      previous?.index ??
      (previousSteps.some((entry) => entry.index === step.index)
        ? Math.max(-1, ...previousSteps.map((entry) => entry.index)) + 1
        : step.index);
    const recorded: StepRecord = index === step.index ? step : { ...step, index };
    yield* ledger.putStep(recorded).pipe(Effect.mapError(unavailable));
    if (recorded.undo !== null) {
      yield* ledger
        .putUndo(recorded.undo, recorded.action.stepId)
        .pipe(Effect.mapError(unavailable));
    }
    yield* store.putStep(runId, recorded).pipe(Effect.mapError(unavailable));
    const summary = yield* current(runId);
    const allSteps = yield* store.steps(runId).pipe(Effect.mapError(unavailable));
    const passed =
      recorded.outcome._tag === "Succeeded" && recorded.outcome.verification === "passed";
    const status: PlanStep["status"] =
      recorded.outcome._tag === "Skipped" ? "skipped" : passed ? "done" : "failed";
    const plan = summary.plan.map((planned) =>
      planned.index === recorded.index
        ? {
            ...planned,
            status,
            verification:
              recorded.outcome._tag === "Succeeded" ? recorded.outcome.verification : "failed",
          }
        : planned,
    );
    const priorCheckpoint = yield* store.checkpoint(runId).pipe(Effect.mapError(unavailable));
    const url = recorded.action.target._tag === "Tab" ? recorded.action.target.origin : null;
    const savedAt = iso(yield* Clock.currentTimeMillis);
    const checkpoint = checkpointAfterStep(
      summary,
      passed
        ? priorCheckpoint
        : {
            ...(priorCheckpoint ?? {
              runId,
              variables: {},
              url,
              lastPageMapHash: null,
              savedAt,
            }),
            planCursor: priorCheckpoint?.planCursor ?? recorded.index,
          },
      recorded,
      url,
    );
    yield* store.putCheckpoint(checkpoint).pipe(Effect.mapError(unavailable));
    const usage = makeRunReceipt({ summary, steps: allSteps }).usage;
    yield* save({
      ...summary,
      state: passed ? summary.state : "blocked",
      plan,
      stepCount: allSteps.length,
      usage,
    });
  });

  return RunService.of({
    start: Effect.fn("RunService.start")(function* (input: RunStartInput) {
      const at = iso(yield* Clock.currentTimeMillis);
      const summary: RunSummary = {
        runId: input.runId ?? AgentRunId.make(`run:${SecureRandom.uuidV4Unsafe()}`),
        parentRunId: input.parentRunId ?? null,
        title: input.title,
        agent: input.agent,
        personaId: input.personaId ?? null,
        machine: input.machine,
        environmentId: input.environmentId,
        threadId: input.threadId ?? null,
        state: "working",
        resumesAt: null,
        declaredOrigins: input.declaredOrigins,
        plan: planOf(input),
        stepCount: 0,
        preludeHash: null,
        preludeChanged: false,
        usage: [],
        startedAt: at,
        finishedAt: null,
      };
      return yield* save(summary);
    }),
    list: store.listRuns().pipe(Effect.mapError(unavailable)),
    get: Effect.fn("RunService.get")((runId) =>
      store.getRun(runId).pipe(Effect.mapError(unavailable)),
    ),
    steps: Effect.fn("RunService.steps")((runId) =>
      store.steps(runId).pipe(Effect.mapError(unavailable)),
    ),
    receipt: Effect.fn("RunService.receipt")(function* (runId: AgentRunId) {
      const saved = yield* store.receipt(runId).pipe(Effect.mapError(unavailable));
      if (saved) return saved;
      const summary = yield* store.getRun(runId).pipe(Effect.mapError(unavailable));
      return summary ? yield* buildReceipt(summary) : null;
    }),
    checkpoint: Effect.fn("RunService.checkpoint")((runId) =>
      store.checkpoint(runId).pipe(Effect.mapError(unavailable)),
    ),
    scrub: Effect.fn("RunService.scrub")(function* (runId: AgentRunId, stepNumber: number) {
      const summary = yield* store.getRun(runId);
      if (!summary) return null;
      const steps = yield* store.steps(runId);
      return scrubToStep(summary, steps, stepNumber);
    }, Effect.mapError(unavailable)),
    setPlan: Effect.fn("RunService.setPlan")(function* (
      runId: AgentRunId,
      plan: ReadonlyArray<Pick<PlanStep, "title" | "target" | "postcondition">>,
      preludeHash: string | null = null,
    ) {
      const summary = yield* store.getRun(runId).pipe(Effect.mapError(unavailable));
      if (!summary) return null;
      const nextPlan = plan.map<PlanStep>((step, index) => ({
        index,
        title: step.title,
        target: step.target,
        postcondition: step.postcondition,
        status: "pending",
        verification: "unchecked",
      }));
      return yield* save({
        ...summary,
        plan: nextPlan,
        preludeHash: preludeHash as RunSummary["preludeHash"],
        preludeChanged:
          summary.preludeHash !== null &&
          preludeHash !== null &&
          summary.preludeHash !== preludeHash,
      });
    }),
    runAction: (<A, E, R>(
      caller: AgentCaller,
      action: AgentAction,
      execute: (authorized: Authorized, next: AgentAction) => Effect.Effect<A, E, R>,
      options: ActionRunOptions<A, E, R> = {},
    ) =>
      Effect.gen(function* () {
        if (!action.runId) {
          return yield* browserToolFailure("invalid_request", "Run actions need action.runId.");
        }
        const exit = yield* Effect.exit(pipeline.run(caller, action, execute, options));
        const step = yield* ledger.step(action.stepId).pipe(Effect.mapError(unavailable));
        if (step) yield* appendStep(action.runId, step);
        yield* exit;
        if (!step) {
          return yield* browserToolFailure("audit_unavailable", "The action record is missing.");
        }
        return step;
      })) as RunService["Service"]["runAction"],
    appendStep,
    finish: Effect.fn("RunService.finish")(function* (
      runId: AgentRunId,
      state: Extract<RunState, "finished" | "failed" | "stopped">,
    ) {
      const existing = yield* store.getRun(runId).pipe(Effect.mapError(unavailable));
      if (!existing) return null;
      const summary = yield* save({
        ...existing,
        state,
        finishedAt: iso(yield* Clock.currentTimeMillis),
      });
      const receipt = yield* buildReceipt(summary);
      yield* store.putReceipt(receipt).pipe(Effect.mapError(unavailable));
      yield* publish(summary);
      return receipt;
    }),
    control: Effect.fn("RunService.control")(function* (runId: AgentRunId, control: RunControl) {
      const summary = yield* store.getRun(runId).pipe(Effect.mapError(unavailable));
      if (!summary) return false;
      const key = runId;
      if (control === "pause") yield* pipeline.pause(key);
      if (control === "resume") yield* pipeline.resume(key);
      if (control === "step") yield* pipeline.next(key);
      if (control === "skip") yield* pipeline.skip(key);
      const state: RunState =
        control === "pause" ? "blocked" : control === "resume" ? "working" : summary.state;
      yield* save({ ...summary, state });
      return true;
    }),
    undo: (<A, E, R>(
      caller: AgentCaller,
      stepId: AgentAction["stepId"],
      adapter: UndoAdapter<A, E, R>,
      options: ActionRunOptions<A, E, R> = {},
    ) =>
      Effect.gen(function* () {
        const original = yield* ledger.step(stepId).pipe(Effect.mapError(unavailable));
        if (original?.action.runId) {
          const summary = yield* current(original.action.runId);
          const actor = (
            caller.principal._tag === "Thread"
              ? `thread:${caller.principal.threadId}`
              : `client:${caller.principal.clientId}`
          ) as AgentAction["agent"];
          if (summary.agent !== actor) {
            return yield* browserToolFailure("no_grant", "This run belongs to another agent.");
          }
        }
        let undoAction: AgentAction | null = null;
        const exit = yield* Effect.exit(
          pipeline.undo(
            caller,
            stepId,
            {
              ...adapter,
              action: (original, capture) => {
                const action = adapter.action(original, capture);
                undoAction = action;
                return action;
              },
            },
            options,
          ),
        );
        if (undoAction) {
          const record = yield* ledger
            .step((undoAction as AgentAction).stepId)
            .pipe(Effect.mapError(unavailable));
          if (record?.action.runId) yield* appendStep(record.action.runId, record);
        }
        yield* exit;
        return true;
      })) as RunService["Service"]["undo"],
    makeReplay: Effect.fn("RunService.makeReplay")(function* (runId: AgentRunId) {
      const summary = yield* store.getRun(runId);
      if (!summary) return null;
      const steps = yield* store.steps(runId);
      const script = makeReplayScript(summary, steps);
      yield* store.putReplay(script);
      return script;
    }, Effect.mapError(unavailable)),
    findReplay: Effect.fn("RunService.findReplay")((origin, intent, slots = {}) =>
      store.replays(new URL(origin).origin).pipe(
        Effect.mapError(unavailable),
        Effect.map((scripts) => findReplay(scripts, origin, intent, slots)),
      ),
    ),
    replay: Effect.fn("RunService.replay")(function* (
      scriptId: ReplayScriptId,
      slots: Readonly<Record<string, string>>,
      adapter: ReplayAdapter,
    ) {
      const script = yield* store.replay(scriptId).pipe(Effect.mapError(unavailable));
      if (!script) {
        return yield* browserToolFailure("invalid_request", `Unknown replay: ${scriptId}`);
      }
      const outcome = yield* Effect.tryPromise({
        try: () => runReplayScript(script, slots, adapter),
        catch: unavailable,
      });
      if (outcome.script.version !== script.version) {
        yield* store.putReplay(outcome.script).pipe(Effect.mapError(unavailable));
      }
      yield* Effect.forEach(outcome.edits, (edit) =>
        store.appendManualEdit(edit).pipe(Effect.mapError(unavailable)),
      );
      return outcome;
    }),
    editManual: Effect.fn("RunService.editManual")((edit) =>
      store.appendManualEdit(edit).pipe(Effect.mapError(unavailable)),
    ),
    manual: Effect.fn("RunService.manual")((origin) =>
      store.manual(origin).pipe(Effect.mapError(unavailable)),
    ),
    scripts: store.replays().pipe(Effect.mapError(unavailable)),
    getScript: Effect.fn("RunService.getScript")((scriptId) =>
      store.replay(scriptId).pipe(Effect.mapError(unavailable)),
    ),
    draftSop: Effect.fn("RunService.draftSop")(function* (runId: AgentRunId) {
      const summary = yield* current(runId);
      const saved = yield* store.receipt(runId).pipe(Effect.mapError(unavailable));
      if (!saved?.canMakeSop) {
        return yield* browserToolFailure(
          "invalid_request",
          "Finish the run with every step verified before drafting an SOP.",
        );
      }
      const steps = yield* store.steps(runId).pipe(Effect.mapError(unavailable));
      const draft: FlowSopDraftInput = sopDraftFromRun(summary, saved, steps);
      yield* store
        .putSopDraft(runId, {
          status: "blocked",
          tool: "keystone_draft_workflow",
          input: draft,
          errorCode: "keystone-stage1a-removed",
        })
        .pipe(Effect.mapError(unavailable));
      // Stage 1B hook: delegate workflow drafting to Keystone Cloud API Anything here.
      return yield* browserToolFailure(
        "browser_unavailable",
        "Keystone workflow drafting is unavailable in Stage 1A; Stage 1B wires Keystone Cloud.",
      );
    }),
  });
});

export const layer = Layer.effect(RunService, make);
