/**
 * Runs, plans, receipts, replay scripts, manuals and model routing. A run is one agent task;
 * its steps are `StepRecord`s from `actions.ts`.
 */
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";
import {
  ActionReversibility,
  ActionTarget,
  Postcondition,
  RiskClass,
  VerificationResult,
} from "./actions.ts";
import {
  ActionStepId,
  AgentKey,
  AgentRunId,
  JsonValue,
  OriginPattern,
  PersonaId,
  ReplayScriptId,
  Sha256Hex,
  WheelhouseMachine,
} from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import { BrowserOrigin, BrowserUrl } from "./browser.ts";

/** @public */
export const RUN_STATES = [
  "working",
  "waiting-on-human",
  "snoozed",
  "rate-limited",
  "blocked",
  "finished",
  "failed",
  "stopped",
] as const;
export const RunState = Schema.Literals(RUN_STATES);
export type RunState = typeof RunState.Type;

export const ModelUsage = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  inputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  calls: NonNegativeInt,
  /** `floor(P/512)*512 / (P + D)` for the run's stable prefix P and new tokens D (2.2). */
  ceilingHitRate: Schema.NullOr(Schema.Finite),
});
export type ModelUsage = typeof ModelUsage.Type;

/** @public */
export const CACHE_BLOCK_TOKENS = 512;

export function cacheCeilingHitRate(prefixTokens: number, newTokens: number): number {
  const total = prefixTokens + newTokens;
  if (total <= 0) return 0;
  return (Math.floor(prefixTokens / CACHE_BLOCK_TOKENS) * CACHE_BLOCK_TOKENS) / total;
}

export const PlanStep = Schema.Struct({
  index: NonNegativeInt,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  target: ActionTarget,
  postcondition: Schema.NullOr(Postcondition),
  status: Schema.Literals(["pending", "running", "done", "failed", "skipped"]),
  verification: VerificationResult,
});
export type PlanStep = typeof PlanStep.Type;

export const RunSummary = Schema.Struct({
  runId: AgentRunId,
  parentRunId: Schema.NullOr(AgentRunId),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  agent: AgentKey,
  personaId: Schema.NullOr(PersonaId),
  machine: WheelhouseMachine,
  environmentId: EnvironmentId,
  threadId: Schema.NullOr(ThreadId),
  state: RunState,
  /** Snoozed wake time or rate-limit retry time. */
  resumesAt: Schema.NullOr(IsoDateTime),
  declaredOrigins: Schema.Array(OriginPattern),
  plan: Schema.Array(PlanStep),
  stepCount: NonNegativeInt,
  preludeHash: Schema.NullOr(Sha256Hex),
  preludeChanged: Schema.Boolean,
  usage: Schema.Array(ModelUsage),
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
});
export type RunSummary = typeof RunSummary.Type;

export const ReceiptWrite = Schema.Struct({
  stepId: ActionStepId,
  risk: RiskClass,
  reversibility: ActionReversibility,
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  before: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  after: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  undoable: Schema.Boolean,
});
export type ReceiptWrite = typeof ReceiptWrite.Type;

export const RunReceipt = Schema.Struct({
  runId: AgentRunId,
  writes: Schema.Array(ReceiptWrite),
  screenshots: Schema.Array(Schema.String.check(Schema.isMaxLength(4_096))),
  links: Schema.Array(BrowserUrl),
  verification: Schema.Struct({
    passed: NonNegativeInt,
    failed: NonNegativeInt,
    unchecked: NonNegativeInt,
  }),
  usage: Schema.Array(ModelUsage),
  durationMs: NonNegativeInt,
  manualCorrections: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  canMakeReplay: Schema.Boolean,
  canMakeSop: Schema.Boolean,
});
export type RunReceipt = typeof RunReceipt.Type;

/** The cascade a replay or self-heal walks, in order. */
export const Locator = Schema.Union([
  Schema.TaggedStruct("AriaRef", { ref: TrimmedNonEmptyString.check(Schema.isMaxLength(64)) }),
  Schema.TaggedStruct("RoleName", {
    role: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
    name: Schema.String.check(Schema.isMaxLength(512)),
  }),
  Schema.TaggedStruct("TestId", { testId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)) }),
  Schema.TaggedStruct("TextAnchor", { text: TrimmedNonEmptyString.check(Schema.isMaxLength(512)) }),
  Schema.TaggedStruct("Css", { selector: TrimmedNonEmptyString.check(Schema.isMaxLength(1_024)) }),
  Schema.TaggedStruct("VisionMark", { x: Schema.Finite, y: Schema.Finite }),
]);
export type Locator = typeof Locator.Type;

export const ReplayStep = Schema.Struct({
  toolName: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  operation: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  locators: Schema.Array(Locator),
  /** Arguments with `{slot}` placeholders and `BrowserSecretRef`s in place of values. */
  args: Schema.Record(Schema.String, JsonValue),
  expectUrl: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2_048))),
  expectAnchorHash: Schema.NullOr(Sha256Hex),
  postcondition: Schema.NullOr(Postcondition),
});
export type ReplayStep = typeof ReplayStep.Type;

export const ReplayScript = Schema.Struct({
  id: ReplayScriptId,
  version: NonNegativeInt,
  origin: BrowserOrigin,
  intent: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  slots: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  steps: Schema.Array(ReplayStep),
  sourceRunId: Schema.NullOr(AgentRunId),
  createdAt: IsoDateTime,
});
export type ReplayScript = typeof ReplayScript.Type;

/** @public */
export const MANUAL_SECTIONS = [
  "Map",
  "How to",
  "Gotchas",
  "Endpoints",
  "Preferences",
  "Last verified",
] as const;

export const SiteManualEdit = Schema.Struct({
  origin: BrowserOrigin,
  section: Schema.Literals(MANUAL_SECTIONS),
  op: Schema.Literals(["append", "replace"]),
  text: Schema.String.check(Schema.isMaxLength(8_000)),
  sourceRunId: Schema.NullOr(AgentRunId),
  fromTakeover: Schema.Boolean,
});
export type SiteManualEdit = typeof SiteManualEdit.Type;

/** Where a durable agent tab resumes after a restart (2.7, item 49). */
export const RunCheckpoint = Schema.Struct({
  runId: AgentRunId,
  planCursor: NonNegativeInt,
  variables: Schema.Record(Schema.String, JsonValue),
  url: Schema.NullOr(BrowserUrl),
  lastPageMapHash: Schema.NullOr(Sha256Hex),
  savedAt: IsoDateTime,
});
export type RunCheckpoint = typeof RunCheckpoint.Type;

/** @public */
export const MODEL_STEP_KINDS = [
  "replay",
  "act",
  "extract",
  "manual",
  "plan",
  "recover",
  "draft",
  "vision",
  "judge",
] as const;
export const ModelStepKind = Schema.Literals(MODEL_STEP_KINDS);
export type ModelStepKind = typeof ModelStepKind.Type;

export const ModelChoice = Schema.Union([
  Schema.TaggedStruct("NoModel", {}),
  Schema.TaggedStruct("Model", {
    providerInstanceId: ProviderInstanceId,
    model: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  }),
]);
export type ModelChoice = typeof ModelChoice.Type;

export const ModelRouteRequest = Schema.Struct({
  kind: ModelStepKind,
  personaId: Schema.NullOr(PersonaId),
  callerHasVision: Schema.Boolean,
});
export type ModelRouteRequest = typeof ModelRouteRequest.Type;

/** @public */
export const RUNS_HTTP_PREFIX = "/api/slp-browser/runs";

/** @public */
export const RUNS_AREA = defineArea({
  area: "runs",
  methods: {
    list: { input: Schema.Void, output: Schema.Array(RunSummary) },
    receipt: { input: Schema.Struct({ runId: AgentRunId }), output: Schema.NullOr(RunReceipt) },
    undo: { input: Schema.Struct({ stepId: ActionStepId }), output: Schema.Boolean },
    makeReplay: { input: Schema.Struct({ runId: AgentRunId }), output: ReplayScriptId },
  },
  events: {
    runChanged: RunSummary,
  },
});
