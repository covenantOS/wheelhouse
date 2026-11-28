/**
 * The desktop link between the Wheelhouse main process and its own server's
 * `/api/slp-browser/agents/*` routes: inventory, binds, wakes, audit rows and agent events.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { BrowserProfile, BrowserProfileId } from "../browserProfile.ts";
import { PreviewTabId } from "../preview.ts";
import {
  AgentActivitySnapshot,
  AgentAuditEntry,
  AgentHandoff,
  AgentHandoffOutcome,
  AgentLendRequest,
  AgentRequestId,
  BrowserItemId,
  BrowserItemKind,
  BrowserTitle,
  BrowserUrl,
  BrowserWindowId,
  LendApprovalPolicy,
  SpaceId,
  SpaceName,
} from "./browser.ts";
import { PolicyKillSwitchState } from "./keystone/policy.ts";

export const AgentInventorySpace = Schema.Struct({
  id: SpaceId,
  name: SpaceName,
  profileId: BrowserProfileId,
  shownInWindow: Schema.Boolean,
});
export type AgentInventorySpace = typeof AgentInventorySpace.Type;

export const AgentInventoryItem = Schema.Struct({
  itemId: BrowserItemId,
  spaceId: Schema.NullOr(SpaceId),
  kind: BrowserItemKind,
  title: BrowserTitle,
  url: Schema.NullOr(BrowserUrl),
  profileId: BrowserProfileId,
  tabId: Schema.NullOr(PreviewTabId),
  shown: Schema.Boolean,
  archived: Schema.Boolean,
  lastAgentInputAt: Schema.NullOr(IsoDateTime),
});
export type AgentInventoryItem = typeof AgentInventoryItem.Type;

export const AgentInventory = Schema.Struct({
  revision: NonNegativeInt,
  spaces: Schema.Array(AgentInventorySpace),
  profiles: Schema.Array(BrowserProfile),
  items: Schema.Array(AgentInventoryItem),
  current: Schema.NullOr(Schema.Struct({ windowId: BrowserWindowId, itemId: BrowserItemId })),
  localLendApproval: LendApprovalPolicy,
  outsideLendApproval: Schema.Literals(["prompt-once-per-client", "always-prompt"]),
});
export type AgentInventory = typeof AgentInventory.Type;

export const AgentBindCommand = Schema.Struct({
  bindId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  tabId: PreviewTabId,
  serverTab: Schema.NullOr(Schema.Struct({ threadId: ThreadId, tabId: PreviewTabId })),
  releasesBindId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
});
export type AgentBindCommand = typeof AgentBindCommand.Type;

export const AgentControlEvent = Schema.Union([
  Schema.TaggedStruct("Activity", { activity: AgentActivitySnapshot }),
  Schema.TaggedStruct("Bind", { bind: AgentBindCommand }),
  Schema.TaggedStruct("Wake", { itemId: BrowserItemId }),
  Schema.TaggedStruct("Audit", {
    entry: AgentAuditEntry.mapFields(({ id: _id, ...fields }) => fields),
  }),
  Schema.TaggedStruct("LendRequest", { request: AgentLendRequest }),
  Schema.TaggedStruct("LendRequestSettled", { requestId: AgentRequestId }),
  Schema.TaggedStruct("Handoff", { handoff: AgentHandoff }),
  Schema.TaggedStruct("HandoffSettled", {
    handoffId: AgentRequestId,
    outcome: AgentHandoffOutcome,
  }),
  Schema.TaggedStruct("KeystoneKillSwitch", {
    state: PolicyKillSwitchState,
  }),
]);
export type AgentControlEvent = typeof AgentControlEvent.Type;

export const AgentBindResult = Schema.Struct({
  bindId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  ok: Schema.Boolean,
});
export type AgentBindResult = typeof AgentBindResult.Type;

export const AgentHumanInput = Schema.Struct({ tabId: PreviewTabId });
export type AgentHumanInput = typeof AgentHumanInput.Type;

export const AGENT_ROUTES = {
  stopAgent: "/api/slp-browser/agents/stop-agent",
  pending: "/api/slp-browser/agents/pending",
  events: "/api/slp-browser/agents/events",
  inventory: "/api/slp-browser/agents/inventory",
  bindResult: "/api/slp-browser/agents/bind-result",
  activity: "/api/slp-browser/agents/activity",
  lend: "/api/slp-browser/agents/lend",
  returnTab: "/api/slp-browser/agents/return",
  takeOver: "/api/slp-browser/agents/take-over",
  handBack: "/api/slp-browser/agents/hand-back",
  humanInput: "/api/slp-browser/agents/human-input",
  stop: "/api/slp-browser/agents/stop",
  stopAll: "/api/slp-browser/agents/stop-all",
  respondToLendRequest: "/api/slp-browser/agents/lend-request",
  resolveHandoff: "/api/slp-browser/agents/handoff",
  audit: "/api/slp-browser/agents/audit",
  clearAudit: "/api/slp-browser/agents/audit/clear",
  grants: "/api/slp-browser/agents/grants",
  resumeGrant: "/api/slp-browser/agents/grants/resume",
  revokeGrant: "/api/slp-browser/agents/grants/revoke",
} as const;
