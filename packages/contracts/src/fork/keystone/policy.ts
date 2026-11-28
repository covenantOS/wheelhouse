import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../../baseSchemas.ts";

export const PolicyMode = Schema.Literals(["allow", "approve", "deny"]);
export type PolicyMode = typeof PolicyMode.Type;

export const PolicyActionKind = Schema.Literals([
  "read",
  "navigate",
  "click",
  "fill",
  "submit",
  "money",
  "secret",
  "script",
  "network",
  "teach",
]);
export type PolicyActionKind = typeof PolicyActionKind.Type;

export const PolicyRule = Schema.Struct({
  id: TrimmedNonEmptyString,
  originPattern: TrimmedNonEmptyString,
  action: Schema.Union([PolicyActionKind, Schema.Literal("*")]),
  mode: PolicyMode,
  reason: Schema.String,
  builtIn: Schema.Boolean,
  updatedAt: IsoDateTime,
});
export type PolicyRule = typeof PolicyRule.Type;

export const PolicyEvaluationRequest = Schema.Struct({
  sessionId: Schema.optional(TrimmedNonEmptyString),
  agentId: TrimmedNonEmptyString,
  origin: Schema.String,
  action: PolicyActionKind,
  targetLabel: Schema.optional(Schema.String),
  target: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  operationHash: Schema.optional(TrimmedNonEmptyString),
  approvalToken: Schema.optional(TrimmedNonEmptyString),
});
export type PolicyEvaluationRequest = typeof PolicyEvaluationRequest.Type;

export const ConsumedApprovalGrant = Schema.Struct({
  grantId: TrimmedNonEmptyString,
  origin: Schema.String,
  action: PolicyActionKind,
  operationHash: Schema.String,
  sessionId: Schema.NullOr(Schema.String),
});
export type ConsumedApprovalGrant = typeof ConsumedApprovalGrant.Type;

export const PolicyEvaluationResult = Schema.Struct({
  decision: PolicyMode,
  reason: Schema.String,
  matchedRuleId: Schema.NullOr(Schema.String),
  hardBlocked: Schema.Boolean,
  killSwitchActive: Schema.Boolean,
  consumedGrant: Schema.optional(Schema.NullOr(ConsumedApprovalGrant)),
  policyRevision: Schema.optional(TrimmedNonEmptyString),
});
export type PolicyEvaluationResult = typeof PolicyEvaluationResult.Type;

export const PolicyKillSwitchState = Schema.Struct({
  globalRevoked: Schema.Boolean,
  revokedSessions: Schema.Array(TrimmedNonEmptyString),
  reason: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
});
export type PolicyKillSwitchState = typeof PolicyKillSwitchState.Type;

export const PendingApprovalPrompt = Schema.Struct({
  id: TrimmedNonEmptyString,
  sessionId: Schema.NullOr(Schema.String),
  agentId: TrimmedNonEmptyString,
  origin: Schema.String,
  action: PolicyActionKind,
  summary: TrimmedNonEmptyString,
  targetLabel: Schema.NullOr(Schema.String),
  target: Schema.optional(Schema.NullOr(Schema.String)),
  operationHash: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  amountLabel: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: IsoDateTime,
});
export type PendingApprovalPrompt = typeof PendingApprovalPrompt.Type;

export const ActionReceipt = Schema.Struct({
  sequence: Schema.Number,
  id: TrimmedNonEmptyString,
  timestamp: IsoDateTime,
  sessionId: Schema.NullOr(Schema.String),
  agentId: TrimmedNonEmptyString,
  origin: Schema.String,
  action: PolicyActionKind,
  toolName: TrimmedNonEmptyString,
  decision: PolicyMode,
  reason: Schema.String,
  argsRedacted: Schema.Record(Schema.String, Schema.Unknown),
  ok: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  prevHash: TrimmedNonEmptyString,
  hash: TrimmedNonEmptyString,
});
export type ActionReceipt = typeof ActionReceipt.Type;

export const ReceiptChainVerification = Schema.Struct({
  valid: Schema.Boolean,
  count: Schema.Number,
  brokenAtSequence: Schema.NullOr(Schema.Number),
  headHash: TrimmedNonEmptyString,
});
export type ReceiptChainVerification = typeof ReceiptChainVerification.Type;

export const PolicyStatusSnapshot = Schema.Struct({
  killSwitch: PolicyKillSwitchState,
  rules: Schema.Array(PolicyRule),
  pendingApprovals: Schema.Array(PendingApprovalPrompt),
  recentReceipts: Schema.Array(ActionReceipt),
  receiptChainValid: Schema.Boolean,
});
export type PolicyStatusSnapshot = typeof PolicyStatusSnapshot.Type;
