import {
  effectiveSpeedMode,
  riskRank,
  type ActionDecision,
  type ActionOutcome,
  type AgentAction,
  type AgentStopOutcome,
  type DebuggerBreakpoint,
  type PeopleRecipientKind,
  type Postcondition,
  type SpeedMode,
  type StepRecord,
  type UndoCapture,
  type VerificationResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";

import { AgentControl, type AgentCaller, type Authorized } from "../browser/agents/AgentControl.ts";
import { browserToolFailure, type BrowserToolFailure } from "../browser/agents/errors.ts";
import {
  makeActionGate,
  type ActionGate,
  type ActionPipelineEvent,
  type GhostTarget,
  type SpeedScope,
} from "./ActionGate.ts";
import { redactSensitiveJson, sharedSecretRegistry } from "../secrets/redact.ts";
import { ApprovalLedger } from "./ApprovalLedger.ts";

const iso = (milliseconds: number) => DateTime.formatIso(DateTime.makeUnsafe(milliseconds));
const auditFailure = () =>
  browserToolFailure(
    "audit_unavailable",
    "The action could not be recorded. Nothing else will run until the action store recovers.",
  );
const deniedFailure = (decision: ActionDecision) =>
  browserToolFailure(
    decision.reason === "stopped" ? "stopped_by_user" : "invalid_request",
    decision.reason === "outside-declared-origins"
      ? "This write is outside the run's declared sites and was not approved."
      : decision.reason === "money-always-asks"
        ? "Spending money needs your approval for each action."
        : "The action was not approved.",
  );
const skippedFailure = () =>
  browserToolFailure("stopped_by_user", "The action was skipped before it ran.");

export interface ActionRunOptions<A, E, R> {
  readonly speed?: SpeedMode | undefined;
  readonly endpointVerified?: boolean | undefined;
  readonly personaId?: Parameters<ApprovalLedger["Service"]["decide"]>[1]["personaId"] | undefined;
  readonly recipient?: PeopleRecipientKind | null | undefined;
  readonly approvalTimeoutMs?: number | undefined;
  readonly ghostTarget?: GhostTarget | null | undefined;
  readonly postcondition?: Postcondition | null | undefined;
  readonly captureUndo?: Effect.Effect<UndoCapture, E, R> | undefined;
  readonly verify?: ((result: A) => Effect.Effect<VerificationResult, E, R>) | undefined;
  readonly beforeThumbnail?: Effect.Effect<string | null, E, R> | undefined;
  readonly afterThumbnail?: Effect.Effect<string | null, E, R> | undefined;
  /** Default: every secret the registry knows and every secret-shaped field is masked. */
  readonly redactResult?: ((result: A) => A) | undefined;
}

export interface UndoAdapter<A, E, R> {
  readonly action: (original: StepRecord, capture: UndoCapture) => AgentAction;
  readonly execute: (
    capture: UndoCapture,
    authorized: Authorized,
    action: AgentAction,
  ) => Effect.Effect<A, E, R>;
}

export interface ActionPipelineService {
  readonly run: <A, E, R>(
    caller: AgentCaller,
    action: AgentAction,
    execute: (authorized: Authorized, action: AgentAction) => Effect.Effect<A, E, R>,
    options?: ActionRunOptions<A, E, R>,
  ) => Effect.Effect<A, E | BrowserToolFailure, R>;
  readonly undo: <A, E, R>(
    caller: AgentCaller,
    stepId: AgentAction["stepId"],
    adapter: UndoAdapter<A, E, R>,
    options?: ActionRunOptions<A, E, R>,
  ) => Effect.Effect<A, E | BrowserToolFailure, R>;
  readonly stopAll: Effect.Effect<AgentStopOutcome, BrowserToolFailure>;
  readonly setSpeed: (scope: SpeedScope, speed: SpeedMode) => Effect.Effect<void>;
  readonly speedFor: (action: AgentAction) => SpeedMode;
  readonly pause: (runKey: string) => Effect.Effect<void>;
  readonly resume: (runKey: string) => Effect.Effect<void>;
  readonly next: (
    runKey: string,
    argsRedacted?: AgentAction["argsRedacted"],
  ) => Effect.Effect<void>;
  readonly skip: (runKey: string) => Effect.Effect<void>;
  readonly veto: (runKey: string) => Effect.Effect<void>;
  readonly setBreakpoints: (
    runKey: string,
    breakpoints: ReadonlyArray<DebuggerBreakpoint>,
  ) => Effect.Effect<void>;
  readonly events: Stream.Stream<ActionPipelineEvent>;
}

export class ActionPipeline extends Context.Service<ActionPipeline, ActionPipelineService>()(
  "t3/fork/actions/ActionPipeline",
) {}

const tabIdOf = (action: AgentAction) =>
  action.target._tag === "Tab" ? action.target.tabId : undefined;

export const make = Effect.fn("ActionPipeline.make")(function* (
  control: AgentControl["Service"],
  ledger: ApprovalLedger["Service"],
  gate?: ActionGate,
): Effect.fn.Return<ActionPipelineService> {
  const actionGate = gate ?? (yield* makeActionGate);
  const indexes = new Map<string, number>();
  const runKeyOf = (action: AgentAction) => action.runId ?? `agent:${action.agent}`;

  const run: ActionPipelineService["run"] = Effect.fn("ActionPipeline.run")(function* <A, E, R>(
    caller: AgentCaller,
    original: AgentAction,
    execute: (authorized: Authorized, action: AgentAction) => Effect.Effect<A, E, R>,
    options: ActionRunOptions<A, E, R> = {},
  ): Effect.fn.Return<A, E | BrowserToolFailure, R> {
    const startedAt = yield* Clock.currentTimeMillis;
    const runKey = runKeyOf(original);
    const index = indexes.get(runKey) ?? 0;
    indexes.set(runKey, index + 1);
    const recipient = options.recipient ?? null;
    let decision = ledger.decide(original, {
      nowMs: startedAt,
      personaId: options.personaId ?? null,
      recipient,
    });
    let working = original;
    yield* ledger.recordDecision(working, decision).pipe(Effect.mapError(auditFailure));
    if (decision.verdict === "refuse") {
      const failure = deniedFailure(decision);
      yield* control.auditRefusal(caller, working.toolName, failure);
      const record = yield* stepRecord(
        working,
        index,
        decision,
        { _tag: "Refused", reason: decision.reason },
        options,
        "normal",
        startedAt,
        null,
        null,
        null,
      );
      yield* ledger.putStep(record).pipe(Effect.mapError(auditFailure));
      return yield* failure;
    }
    const beforeDebug: Effect.Effect<ActionDecision, BrowserToolFailure> =
      decision.verdict === "ask"
        ? Effect.gen(function* () {
            const approval = yield* ledger.requestApproval(
              working,
              recipient,
              Duration.millis(options.approvalTimeoutMs ?? 300_000),
              options.personaId ?? null,
              decision.reason === "confirm-customer-message",
            );
            const answered = yield* approval.decision;
            yield* ledger.recordDecision(working, answered, approval.request.id);
            return answered;
          }).pipe(Effect.mapError(auditFailure))
        : Effect.succeed(decision);

    const requestedSpeed = options.speed ?? actionGate.speedFor(working);
    const speed = effectiveSpeedMode(
      requestedSpeed,
      working.risk,
      options.endpointVerified ?? false,
    );
    const gated = yield* actionGate.gate(
      working,
      index,
      requestedSpeed,
      options.endpointVerified ?? working.risk === "read",
      options.ghostTarget ?? null,
      beforeDebug,
    );
    decision = gated.decision ?? decision;
    working = gated.action;
    if (decision.verdict !== "allow") {
      const failure = deniedFailure(decision);
      yield* control.auditRefusal(caller, working.toolName, failure);
      return yield* failure;
    }
    if (gated.skipped) {
      const record = yield* stepRecord(
        working,
        index,
        decision,
        { _tag: "Skipped", by: speed === "careful" ? "veto" : "debugger" },
        options,
        speed,
        startedAt,
        null,
        null,
        null,
      );
      yield* ledger.putStep(record).pipe(Effect.mapError(auditFailure));
      return yield* skippedFailure();
    }

    const beforeThumbnail =
      options.beforeThumbnail === undefined ? null : yield* options.beforeThumbnail;
    const undo =
      riskRank(working.risk) >= riskRank("submit") && options.captureUndo !== undefined
        ? yield* options.captureUndo
        : null;
    if (undo !== null) {
      yield* ledger.putUndo(undo, working.stepId).pipe(Effect.mapError(auditFailure));
    }
    let verification: VerificationResult = options.verify === undefined ? "unchecked" : "failed";
    const executeGuarded = control.guard<A, E, R>(
      caller,
      { toolName: working.toolName, operation: working.operation, tabId: tabIdOf(working) },
      (authorized) =>
        Effect.gen(function* () {
          const result = yield* execute(authorized, working);
          if (options.verify !== undefined) verification = yield* options.verify(result);
          return options.redactResult === undefined
            ? redactSensitiveJson(result, sharedSecretRegistry)
            : options.redactResult(result);
        }),
    );
    return yield* executeGuarded.pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          const outcome: ActionOutcome = Exit.isSuccess(exit)
            ? { _tag: "Succeeded", verification }
            : { _tag: "Failed", error: "Tool execution failed" };
          const afterThumbnail =
            Exit.isSuccess(exit) && options.afterThumbnail !== undefined
              ? yield* options.afterThumbnail.pipe(Effect.orElseSucceed(() => null))
              : null;
          const record = yield* stepRecord(
            working,
            index,
            decision,
            outcome,
            options,
            speed,
            startedAt,
            beforeThumbnail,
            afterThumbnail,
            undo,
          );
          yield* ledger.putStep(record).pipe(Effect.mapError(auditFailure));
          yield* actionGate.after(working);
        }),
      ),
    );
  });

  const service: ActionPipelineService = {
    run,
    undo: Effect.fn("ActionPipeline.undo")(function* <A, E, R>(
      caller: AgentCaller,
      stepId: AgentAction["stepId"],
      adapter: UndoAdapter<A, E, R>,
      options: ActionRunOptions<A, E, R> = {},
    ): Effect.fn.Return<A, E | BrowserToolFailure, R> {
      const [original, capture] = yield* Effect.all([
        ledger.step(stepId),
        ledger.undo(stepId),
      ]).pipe(Effect.mapError(auditFailure));
      if (original === null || capture === null) {
        return yield* browserToolFailure(
          "invalid_request",
          "That step has no reversible snapshot.",
        );
      }
      const inverse = adapter.action(original, capture);
      return yield* run(
        caller,
        inverse,
        (authorized, action) => adapter.execute(capture, authorized, action),
        options,
      );
    }),
    stopAll: control.stopAll,
    setSpeed: actionGate.setSpeed,
    speedFor: actionGate.speedFor,
    pause: actionGate.pause,
    resume: actionGate.resume,
    next: actionGate.next,
    skip: actionGate.skip,
    veto: actionGate.veto,
    setBreakpoints: actionGate.setBreakpoints,
    events: actionGate.events,
  };
  return ActionPipeline.of(service);
});

const stepRecord = <A, E, R>(
  action: AgentAction,
  index: number,
  decision: ActionDecision,
  outcome: ActionOutcome,
  options: ActionRunOptions<A, E, R>,
  speed: SpeedMode,
  startedAtMs: number,
  beforeThumbnail: string | null,
  afterThumbnail: string | null,
  undo: UndoCapture | null,
): Effect.Effect<StepRecord> =>
  Clock.currentTimeMillis.pipe(
    Effect.map((finishedAt) => ({
      action,
      index,
      decision,
      outcome,
      postcondition: options.postcondition ?? null,
      undo,
      network: [],
      beforeThumbnail,
      afterThumbnail,
      speed,
      startedAt: iso(startedAtMs),
      finishedAt: iso(finishedAt),
    })),
  );

/**
 * Stop all, from any surface, also ends approval windows and pending asks and releases debugger
 * holds: both register as AgentControl Stop hooks for the layer's lifetime.
 */
export const layer = Layer.effect(
  ActionPipeline,
  Effect.gen(function* () {
    const control = yield* AgentControl;
    const ledger = yield* ApprovalLedger;
    const gate = yield* makeActionGate;
    yield* control.onStopAll(
      Effect.all([ledger.stopAll, gate.stopAll], { concurrency: "unbounded", discard: true }).pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("Stop all could not record the end of every approval window", {
            cause,
          }).pipe(Effect.as(false)),
        ),
      ),
    );
    return yield* make(control, ledger, gate);
  }),
);
