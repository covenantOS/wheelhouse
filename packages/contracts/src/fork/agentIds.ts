/**
 * Wheelhouse wave 2 ids and scopes shared by the agent capability contracts
 *. Every schema encodes to itself.
 */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../baseSchemas.ts";

const ID_PATTERN = /^[A-Za-z0-9_.:-]+$/;
const makeWheelhouseId = <Brand extends string>(brand: Parameters<typeof Schema.brand<Brand>>[0]) =>
  TrimmedNonEmptyString.check(Schema.isMaxLength(128), Schema.isPattern(ID_PATTERN)).pipe(
    Schema.brand<Brand>(brand),
  );

export const AgentRunId = makeWheelhouseId("AgentRunId");
export type AgentRunId = typeof AgentRunId.Type;
export const ActionStepId = makeWheelhouseId("ActionStepId");
export type ActionStepId = typeof ActionStepId.Type;
export const ApprovalGrantId = makeWheelhouseId("ApprovalGrantId");
export type ApprovalGrantId = typeof ApprovalGrantId.Type;
export const AgentApprovalRequestId = makeWheelhouseId("AgentApprovalRequestId");
export type AgentApprovalRequestId = typeof AgentApprovalRequestId.Type;
export const HumanAskId = makeWheelhouseId("HumanAskId");
export type HumanAskId = typeof HumanAskId.Type;
export const EventSubscriptionId = makeWheelhouseId("EventSubscriptionId");
export type EventSubscriptionId = typeof EventSubscriptionId.Type;
export const PersonaId = makeWheelhouseId("PersonaId");
export type PersonaId = typeof PersonaId.Type;
export const GoalId = makeWheelhouseId("GoalId");
export type GoalId = typeof GoalId.Type;
export const WatcherId = makeWheelhouseId("WatcherId");
export type WatcherId = typeof WatcherId.Type;
export const TriggerId = makeWheelhouseId("TriggerId");
export type TriggerId = typeof TriggerId.Type;
export const SiteEndpointId = makeWheelhouseId("SiteEndpointId");
export type SiteEndpointId = typeof SiteEndpointId.Type;
export const ReplayScriptId = makeWheelhouseId("ReplayScriptId");
export type ReplayScriptId = typeof ReplayScriptId.Type;
export const NativeWindowRef = makeWheelhouseId("NativeWindowRef");
export type NativeWindowRef = typeof NativeWindowRef.Type;
export const DownloadRuleId = makeWheelhouseId("DownloadRuleId");
export type DownloadRuleId = typeof DownloadRuleId.Type;
export const BoostId = makeWheelhouseId("BoostId");
export type BoostId = typeof BoostId.Type;
export const SessionLeaseId = makeWheelhouseId("SessionLeaseId");
export type SessionLeaseId = typeof SessionLeaseId.Type;
export const DeviceKeyId = makeWheelhouseId("DeviceKeyId");
export type DeviceKeyId = typeof DeviceKeyId.Type;
export const CoBrowseGrantId = makeWheelhouseId("CoBrowseGrantId");
export type CoBrowseGrantId = typeof CoBrowseGrantId.Type;

/**
 * Who an action belongs to, as one stable string: `thread:<threadId>`, `client:<outsideClientId>`,
 * `persona:<personaId>`, `bot`, or `guest:<keystoneUser>` for a co-browsing teammate.
 */
export const AgentKey = TrimmedNonEmptyString.check(
  Schema.isMaxLength(300),
  Schema.isPattern(/^(thread:.+|client:.+|persona:.+|guest:.+|bot)$/),
);
export type AgentKey = typeof AgentKey.Type;

/** A Keystone client slug, such as `kincaid-electric`. */
export const ClientSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(96),
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/),
);
export type ClientSlug = typeof ClientSlug.Type;

/** A bare host such as `app.towbook.com`. */
export const SiteHost = TrimmedNonEmptyString.check(
  Schema.isMaxLength(253),
  Schema.isPattern(/^[a-z0-9.-]+(:\d+)?$/),
);
export type SiteHost = typeof SiteHost.Type;

/**
 * An origin or an origin pattern: `https://mail.google.com`, `https://*.towbook.com`. A path,
 * query or bare `*` is never valid here; "every site" is `AllSites` in the scope unions.
 */
export const OriginPattern = TrimmedNonEmptyString.check(
  Schema.isMaxLength(2_048),
  Schema.isPattern(/^(https?|wheelhouse):\/\/(\*\.)?[^/*?#\s]+$/),
);
export type OriginPattern = typeof OriginPattern.Type;

/** Matches an origin against a pattern; `*.` covers subdomains, never the bare parent domain. */
export function originMatches(pattern: OriginPattern, origin: string): boolean {
  const wildcard = pattern.indexOf("://*.");
  if (wildcard < 0) return pattern === origin;
  const scheme = pattern.slice(0, wildcard + 3);
  const suffix = pattern.slice(wildcard + 4);
  if (!origin.startsWith(scheme) || !origin.endsWith(suffix)) return false;
  const host = origin.slice(scheme.length);
  return host.length > suffix.length && !host.includes("/");
}

/** A SHA-256 hex digest. */
export const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
export type Sha256Hex = typeof Sha256Hex.Type;

/** Base64 (standard alphabet, padded). Ciphertext and wrapped keys travel only in this form. */
export const Base64Text = Schema.String.check(
  Schema.isMaxLength(16_777_216),
  Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/),
);
export type Base64Text = typeof Base64Text.Type;

/** A bounded JSON value carried as data, never interpreted as instructions. */
export const JsonValue = Schema.Unknown;
export type JsonValue = typeof JsonValue.Type;

/** A JSON Schema object (tool inputs, site endpoint bodies, `human_ask` forms). */
export const JsonSchemaObject = Schema.Record(Schema.String, Schema.Unknown);
export type JsonSchemaObject = typeof JsonSchemaObject.Type;

/** Machines in Will's fleet that run agents or Wheelhouse. */
export const WheelhouseMachine = Schema.Literals(["pc", "mac", "lewis", "cloud"]);
export type WheelhouseMachine = typeof WheelhouseMachine.Type;
