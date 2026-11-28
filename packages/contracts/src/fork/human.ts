/**
 * The human API: `human_ask` with presence
 * routing and phone escalation, batch review, and scoped co-browsing grants. Nothing blocks
 * forever: every ask carries a default and a timeout.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { PreviewTabId } from "../preview.ts";
import { RiskClass } from "./actions.ts";
import {
  AgentKey,
  AgentRunId,
  CoBrowseGrantId,
  HumanAskId,
  JsonSchemaObject,
  JsonValue,
} from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import { BrowserOrigin, SpaceId } from "./browser.ts";

/** @public */
export const HUMAN_ASK_PHONE_ESCALATION_MS = 60_000;
/** @public */
export const HUMAN_ASK_MAX_TIMEOUT_MS = 24 * 3_600_000;

const Label = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

export const HumanAskOption = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  label: Label,
});
export type HumanAskOption = typeof HumanAskOption.Type;

export const HumanBatchRow = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  title: Label,
  preview: Schema.String.check(Schema.isMaxLength(20_000)),
  risk: RiskClass,
});
export type HumanBatchRow = typeof HumanBatchRow.Type;

export const HumanAskKind = Schema.Union([
  Schema.TaggedStruct("Confirm", {}),
  Schema.TaggedStruct("Choice", {
    options: Schema.Array(HumanAskOption).check(Schema.isMinLength(2)),
    multiple: Schema.Boolean,
  }),
  Schema.TaggedStruct("Text", { multiline: Schema.Boolean }),
  Schema.TaggedStruct("Number", {
    min: Schema.NullOr(Schema.Finite),
    max: Schema.NullOr(Schema.Finite),
  }),
  Schema.TaggedStruct("PickTab", {}),
  Schema.TaggedStruct("PickElement", { tabId: PreviewTabId }),
  Schema.TaggedStruct("PickFile", {
    extensions: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(16))),
  }),
  Schema.TaggedStruct("Form", { schema: JsonSchemaObject }),
  Schema.TaggedStruct("ApproveBatch", {
    rows: Schema.Array(HumanBatchRow).check(Schema.isMinLength(1)),
  }),
  /** Answered with the string `approved` or `changes: <note>`; structured edits ride `ApproveBatch`. */
  Schema.TaggedStruct("Review", {
    view: Schema.Literals(["diff", "table", "tab"]),
    content: JsonValue,
  }),
]);
export type HumanAskKind = typeof HumanAskKind.Type;

export const HumanAskUrgency = Schema.Literals(["low", "normal", "high"]);
export type HumanAskUrgency = typeof HumanAskUrgency.Type;

/** One candidate Will can pick for `PickTab`, `PickElement` and `PickFile`. */
export const HumanPick = Schema.Struct({
  id: Label,
  label: Label,
  detail: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type HumanPick = typeof HumanPick.Type;

export const HumanAsk = Schema.Struct({
  id: HumanAskId,
  runId: Schema.NullOr(AgentRunId),
  agent: AgentKey,
  question: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
  kind: HumanAskKind,
  default: JsonValue,
  timeoutMs: PositiveInt.check(Schema.isLessThanOrEqualTo(HUMAN_ASK_MAX_TIMEOUT_MS)),
  urgency: HumanAskUrgency,
  origin: Schema.NullOr(BrowserOrigin),
  tabId: Schema.NullOr(PreviewTabId),
  picks: Schema.optional(Schema.Array(HumanPick)),
  askedAt: IsoDateTime,
});
export type HumanAsk = typeof HumanAsk.Type;

export const HumanDevice = Schema.Literals(["browser", "t3", "phone", "bot-preanswer", "timeout"]);
export type HumanDevice = typeof HumanDevice.Type;

export const HumanBatchVerdict = Schema.Struct({
  rowId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  verdict: Schema.Literals(["approve", "edit", "skip"]),
  edited: Schema.NullOr(Schema.String.check(Schema.isMaxLength(20_000))),
});
export type HumanBatchVerdict = typeof HumanBatchVerdict.Type;

export const HumanAnswer = Schema.Struct({
  askId: HumanAskId,
  answeredOn: HumanDevice,
  value: JsonValue,
  batch: Schema.NullOr(Schema.Array(HumanBatchVerdict)),
  /** "Always for this site" writes a preference; "always for this agent" a policy rule. */
  remember: Schema.Literals(["none", "site", "agent"]),
  answeredAt: IsoDateTime,
  /** Bot pre-answers stay undoable for ten minutes. */
  undoableUntil: Schema.NullOr(IsoDateTime),
});
export type HumanAnswer = typeof HumanAnswer.Type;

export const HumanPresence = Schema.Struct({
  device: Schema.Literals(["browser", "t3", "phone"]),
  lastInputAt: IsoDateTime,
});
export type HumanPresence = typeof HumanPresence.Type;

export const CoBrowseGrant = Schema.Struct({
  id: CoBrowseGrantId,
  guest: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  guestKind: Schema.Literals(["teammate", "teammate-agent"]),
  target: Schema.Union([
    Schema.TaggedStruct("Tab", { tabId: PreviewTabId }),
    Schema.TaggedStruct("Space", { spaceId: SpaceId }),
  ]),
  mode: Schema.Literals(["read", "act"]),
  classes: Schema.Array(RiskClass),
  expiresAt: IsoDateTime,
  revokedAt: Schema.NullOr(IsoDateTime),
});
export type CoBrowseGrant = typeof CoBrowseGrant.Type;

/** The phone's stop: one run, one thread, one lease, or every run. */
export const HumanStopInput = Schema.Struct({
  runId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  leaseId: Schema.optional(Schema.String),
  all: Schema.optional(Schema.Boolean),
});
export type HumanStopInput = typeof HumanStopInput.Type;

/** A row of `GET /api/slp-browser/human/runs`: what an agent is doing, as the phone lists it. */
export const HumanPhoneRun = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  leaseId: Schema.NullOr(Schema.String),
  tabId: Schema.String,
  driving: Schema.Boolean,
  humanControl: Schema.Boolean,
  waitingAsks: NonNegativeInt,
});
export type HumanPhoneRun = typeof HumanPhoneRun.Type;

/** @public */
export const HUMAN_HTTP_PREFIX = "/api/slp-browser/human";

/** @public */
export const HUMAN_AREA = defineArea({
  area: "human",
  methods: {
    pending: { input: Schema.Void, output: Schema.Array(HumanAsk) },
    answer: { input: HumanAnswer, output: Schema.Void },
  },
  events: {
    asked: HumanAsk,
    settled: Schema.Struct({ askId: HumanAskId }),
  },
});
