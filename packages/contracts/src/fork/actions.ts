/**
 * The action pipeline contract: every agent
 * action from any caller is an `AgentAction` that passes classify, policy, gate, snapshot,
 * execute (inside `AgentControl.guard`), verify, record and redact.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { PreviewTabId } from "../preview.ts";
import {
  ActionStepId,
  AgentKey,
  AgentRunId,
  ApprovalGrantId,
  ClientSlug,
  JsonValue,
  NativeWindowRef,
  OriginPattern,
  SiteEndpointId,
} from "./agentIds.ts";
import { BrowserOrigin } from "./browser.ts";

/** @public */
export const RISK_CLASSES = [
  "read",
  "navigate",
  "input",
  "submit",
  "people",
  "money",
  "publish",
  "account",
  "destructive",
] as const;
export const RiskClass = Schema.Literals(RISK_CLASSES);
export type RiskClass = typeof RiskClass.Type;

/** Classes allowed with no grant at all. */
export const DEFAULT_ALLOWED_RISK_CLASSES: ReadonlyArray<RiskClass> = ["read", "navigate", "input"];

/** Ordered low to high; the classifier errs toward the higher class. */
export function riskRank(risk: RiskClass): number {
  return RISK_CLASSES.indexOf(risk);
}

export const ActionReversibility = Schema.Literals(["reversible", "compensable", "irreversible"]);
export type ActionReversibility = typeof ActionReversibility.Type;

export const ActionTarget = Schema.Union([
  Schema.TaggedStruct("Tab", { tabId: PreviewTabId, origin: Schema.NullOr(BrowserOrigin) }),
  Schema.TaggedStruct("NativeWindow", {
    window: NativeWindowRef,
    app: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  }),
  Schema.TaggedStruct("Keystone", {
    tool: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    client: Schema.NullOr(ClientSlug),
  }),
  Schema.TaggedStruct("SiteTool", { origin: BrowserOrigin, endpointId: SiteEndpointId }),
  Schema.TaggedStruct("File", { path: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)) }),
  Schema.TaggedStruct("SlpApp", {
    appId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  }),
  Schema.TaggedStruct("None", {}),
]);
export type ActionTarget = typeof ActionTarget.Type;

/**
 * What a person must see before a high class runs: the exact recipient and text, the amount and
 * payee, or the published or deleted target. Values are shown to Will, never to a model.
 */
export const ActionPreview = Schema.Struct({
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  recipients: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(320))),
  body: Schema.NullOr(Schema.String.check(Schema.isMaxLength(20_000))),
  amount: Schema.NullOr(
    Schema.Struct({
      value: Schema.Finite,
      currency: TrimmedNonEmptyString.check(Schema.isMaxLength(8)),
      payee: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
    }),
  ),
  target: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(2_048))),
});
export type ActionPreview = typeof ActionPreview.Type;

export const AgentAction = Schema.Struct({
  stepId: ActionStepId,
  runId: Schema.NullOr(AgentRunId),
  agent: AgentKey,
  toolName: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  operation: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  target: ActionTarget,
  risk: RiskClass,
  reversibility: ActionReversibility,
  /** Redacted arguments: secret values, card numbers and tokens already replaced. */
  argsRedacted: Schema.Record(Schema.String, JsonValue),
  preview: Schema.NullOr(ActionPreview),
  /** The origins the run declared at start; a write elsewhere asks (4.3). */
  declaredOrigins: Schema.Array(OriginPattern),
  requestedAt: IsoDateTime,
  /**
   * No grant, mode or window covers it: Will answers this one action (arbitrary page scripts on
   * hosts outside his Scripts allowed list).
   */
  askEachTime: Schema.optionalKey(Schema.Boolean),
});
export type AgentAction = typeof AgentAction.Type;

/** @public */
export const SPEED_MODES = ["lightning", "quick", "normal", "careful", "step"] as const;
export const SpeedMode = Schema.Literals(SPEED_MODES);
export type SpeedMode = typeof SpeedMode.Type;

export interface SpeedModeProfile {
  readonly ghostMs: number;
  readonly vetoMs: number;
  readonly waitsForNext: boolean;
  readonly screenshotsBefore: boolean;
}

/**
 * Section 4.4 table.
 * @public
 */
export const SPEED_MODE_PROFILES: Readonly<Record<SpeedMode, SpeedModeProfile>> = {
  lightning: { ghostMs: 0, vetoMs: 0, waitsForNext: false, screenshotsBefore: false },
  quick: { ghostMs: 150, vetoMs: 0, waitsForNext: false, screenshotsBefore: false },
  normal: { ghostMs: 400, vetoMs: 0, waitsForNext: false, screenshotsBefore: true },
  careful: { ghostMs: 400, vetoMs: 1_500, waitsForNext: false, screenshotsBefore: true },
  step: { ghostMs: 400, vetoMs: 0, waitsForNext: true, screenshotsBefore: true },
};

/** Risk raises the floor: an unverified `submit` and every always-ask class run at least Careful. */
export function effectiveSpeedMode(
  requested: SpeedMode,
  risk: RiskClass,
  endpointVerified: boolean,
): SpeedMode {
  const floor: SpeedMode =
    riskRank(risk) > riskRank("submit") || (risk === "submit" && !endpointVerified)
      ? "careful"
      : "lightning";
  return SPEED_MODES.indexOf(requested) >= SPEED_MODES.indexOf(floor) ? requested : floor;
}

export const DebuggerState = Schema.Literals(["running", "paused", "stepping"]);
export type DebuggerState = typeof DebuggerState.Type;

export const DebuggerBreakpoint = Schema.Union([
  Schema.TaggedStruct("OnRisk", { risk: RiskClass }),
  Schema.TaggedStruct("OnOrigin", { origin: OriginPattern }),
  Schema.TaggedStruct("OnTool", { toolName: TrimmedNonEmptyString.check(Schema.isMaxLength(128)) }),
  Schema.TaggedStruct("OnStep", { index: NonNegativeInt }),
]);
export type DebuggerBreakpoint = typeof DebuggerBreakpoint.Type;

/** A check the runtime runs itself, independent of the model's claim (2.5.2). */
export const Postcondition = Schema.Union([
  Schema.TaggedStruct("UrlMatches", { pattern: Schema.String.check(Schema.isMaxLength(2_048)) }),
  Schema.TaggedStruct("ElementText", {
    locator: Schema.String.check(Schema.isMaxLength(1_024)),
    contains: Schema.String.check(Schema.isMaxLength(2_048)),
  }),
  Schema.TaggedStruct("ElementState", {
    locator: Schema.String.check(Schema.isMaxLength(1_024)),
    state: Schema.Literals(["visible", "hidden", "checked", "unchecked", "enabled", "disabled"]),
  }),
  Schema.TaggedStruct("NetworkResponse", {
    pathTemplate: Schema.String.check(Schema.isMaxLength(2_048)),
    status: Schema.NullOr(Schema.Int),
    field: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
    equals: Schema.NullOr(JsonValue),
  }),
  Schema.TaggedStruct("KeystoneValue", {
    tool: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    args: Schema.Record(Schema.String, JsonValue),
    field: Schema.String.check(Schema.isMaxLength(256)),
    equals: JsonValue,
  }),
  Schema.TaggedStruct("FileExists", {
    path: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
    minBytes: NonNegativeInt,
  }),
  Schema.TaggedStruct("NativeValue", {
    window: NativeWindowRef,
    ref: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
    equals: Schema.String.check(Schema.isMaxLength(4_096)),
  }),
  /** Fuzzy checks go to a judge model that did not act. */
  Schema.TaggedStruct("Judge", { claim: TrimmedNonEmptyString.check(Schema.isMaxLength(1_024)) }),
]);
export type Postcondition = typeof Postcondition.Type;

export const VerificationResult = Schema.Literals(["passed", "failed", "unchecked"]);
export type VerificationResult = typeof VerificationResult.Type;

export const ActionDecisionReason = Schema.Literals([
  "default-allow",
  "covered-by-grant",
  "answered-by-human",
  "always-ask",
  "money-always-asks",
  "outside-declared-origins",
  "no-grant",
  "refused-by-rule",
  "narrowed-by-persona",
  "stopped",
  "confirm-customer-message",
]);
export type ActionDecisionReason = typeof ActionDecisionReason.Type;

export const ActionDecision = Schema.Struct({
  verdict: Schema.Literals(["allow", "ask", "refuse"]),
  reason: ActionDecisionReason,
  grantId: Schema.NullOr(ApprovalGrantId),
});
export type ActionDecision = typeof ActionDecision.Type;

export const ActionOutcome = Schema.Union([
  Schema.TaggedStruct("Succeeded", { verification: VerificationResult }),
  Schema.TaggedStruct("Failed", { error: Schema.String.check(Schema.isMaxLength(2_048)) }),
  Schema.TaggedStruct("Refused", { reason: ActionDecisionReason }),
  Schema.TaggedStruct("Skipped", { by: Schema.Literals(["human", "debugger", "veto"]) }),
  Schema.TaggedStruct("Stopped", {}),
]);
export type ActionOutcome = typeof ActionOutcome.Type;

export const NetworkCallSummary = Schema.Struct({
  method: TrimmedNonEmptyString.check(Schema.isMaxLength(16)),
  pathTemplate: Schema.String.check(Schema.isMaxLength(2_048)),
  status: Schema.Int,
});
export type NetworkCallSummary = typeof NetworkCallSummary.Type;

export const UndoCapture = Schema.Union([
  Schema.TaggedStruct("FormValues", {
    tabId: PreviewTabId,
    fields: Schema.Array(
      Schema.Struct({
        locator: Schema.String.check(Schema.isMaxLength(1_024)),
        value: Schema.String.check(Schema.isMaxLength(20_000)),
      }),
    ),
  }),
  Schema.TaggedStruct("SiteResource", {
    endpointId: SiteEndpointId,
    inverseEndpointId: Schema.NullOr(SiteEndpointId),
    before: JsonValue,
  }),
  Schema.TaggedStruct("NativeValue", {
    window: NativeWindowRef,
    ref: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
    before: Schema.String.check(Schema.isMaxLength(20_000)),
  }),
  Schema.TaggedStruct("Url", { tabId: PreviewTabId, url: Schema.String }),
  Schema.TaggedStruct("Steps", {
    steps: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  }),
]);
export type UndoCapture = typeof UndoCapture.Type;

export const StepRecord = Schema.Struct({
  action: AgentAction,
  index: NonNegativeInt,
  decision: ActionDecision,
  outcome: ActionOutcome,
  postcondition: Schema.NullOr(Postcondition),
  undo: Schema.NullOr(UndoCapture),
  network: Schema.Array(NetworkCallSummary),
  beforeThumbnail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  afterThumbnail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  speed: SpeedMode,
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
});
export type StepRecord = typeof StepRecord.Type;

export const UndoInput = Schema.Struct({ stepId: ActionStepId });
export type UndoInput = typeof UndoInput.Type;

/** The isolated world the activation guard lives in, shared by the desktop and the server. */
export const ACTIVATION_GUARD_WORLD = "wheelhouse-guard";

/**
 * The activation guard's document-start relay, registered in
 * the isolated `ACTIVATION_GUARD_WORLD` on every guest page from creation, so its window capture
 * listeners precede any the page adds and the page cannot reach it.
 */
export const EARLY_ACTIVATION_GUARD_SOURCE = `(() => {
  if (globalThis.__wheelhouseEarly !== undefined) return;
  const listen = EventTarget.prototype.addEventListener;
  const types = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick",
    "contextmenu", "keydown", "keypress", "beforeinput", "keyup"];
  let handler = null;
  const relay = (event) => { if (handler !== null) handler(event); };
  for (const type of types) listen.call(window, type, relay, true);
  Object.defineProperty(globalThis, "__wheelhouseEarly", { configurable: false, value: Object.freeze({
    attach(next) { if (handler !== null) return false; handler = next; return true; },
  }) });
})()`;
