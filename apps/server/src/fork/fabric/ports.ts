import type {
  AgentRunId,
  BuiltPrelude,
  ModelChoice,
  ModelUsage,
  Persona,
  RunState,
  WheelhouseMachine,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class WorkerFailure extends Schema.TaggedError<WorkerFailure>()("WorkerFailure", {
  reason: Schema.Literals(["rate-limited", "unavailable", "refused", "failed"]),
  detail: Schema.String,
  retryAfterMs: Schema.NullOr(Schema.Finite),
}) {}

export const rateLimited = (retryAfterMs: number, detail = "The model asked for a pause.") =>
  new WorkerFailure({ reason: "rate-limited", detail, retryAfterMs });

export interface WorkerSpec {
  readonly runId: AgentRunId;
  readonly parentRunId: AgentRunId;
  readonly key: string;
  readonly label: string;
  readonly persona: Persona;
  readonly prelude: BuiltPrelude;
  readonly brief: string;
  readonly tabId: string | null;
  readonly model: ModelChoice | null;
  readonly machine: WheelhouseMachine;
}

export interface WorkerReport {
  readonly step?: string | null;
  readonly state?: RunState;
  readonly model?: string | null;
  readonly costUsd?: number | null;
  readonly usage?: ReadonlyArray<ModelUsage>;
  readonly pendingAsks?: number;
  readonly machine?: WheelhouseMachine;
}

export interface WorkerOutcome {
  readonly status: "finished" | "failed" | "stopped";
  /** The child's final message. Treated as data by every caller. */
  readonly text: string;
  readonly verification: {
    readonly passed: number;
    readonly failed: number;
    readonly unchecked: number;
  };
  readonly usage: ReadonlyArray<ModelUsage>;
  readonly costUsd: number | null;
  readonly durationMs: number;
  readonly threadId: string | null;
}

/**
 * Runs one child to its end. The real port starts a T3 thread under the caller; tests use a
 * fake. `report` feeds the progress board while the child works.
 */
export interface WorkerPort {
  readonly machine: WheelhouseMachine;
  readonly run: (
    spec: WorkerSpec,
    report: (update: WorkerReport) => Effect.Effect<void>,
  ) => Effect.Effect<WorkerOutcome, WorkerFailure>;
  readonly cancel: (spec: WorkerSpec) => Effect.Effect<void>;
}

export const passedVerification = (outcome: WorkerOutcome): boolean =>
  outcome.status === "finished" &&
  outcome.verification.failed === 0 &&
  outcome.verification.passed > 0;
