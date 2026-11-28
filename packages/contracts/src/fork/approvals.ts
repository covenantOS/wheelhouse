/**
 * The approval ledger: grants per action,
 * class or mode, per agent and site, for an hour, today, a run or always. Money always asks, in
 * every mode. `decideApproval` is the reference decision the L9 ledger must match.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import {
  DEFAULT_ALLOWED_RISK_CLASSES,
  RiskClass,
  riskRank,
  type ActionDecision,
  AgentAction,
} from "./actions.ts";
import {
  AgentKey,
  AgentRunId,
  ApprovalGrantId,
  AgentApprovalRequestId,
  OriginPattern,
  PersonaId,
  originMatches,
} from "./agentIds.ts";
import { defineArea } from "./areas.ts";

/** @public */
export const APPROVAL_MODES = ["allow-everything", "yolo"] as const;
export const ApprovalMode = Schema.Literals(APPROVAL_MODES);
export type ApprovalMode = typeof ApprovalMode.Type;

/** "Allow everything": all but money, messages to people, publishing, deletes and account changes. */
export const ALLOW_EVERYTHING_CLASSES: ReadonlyArray<RiskClass> = [
  "read",
  "navigate",
  "input",
  "submit",
];
/** "YOLO": adds publishing, deletes, account changes and messages to people (see `yoloPeople`). */
export const YOLO_CLASSES: ReadonlyArray<RiskClass> = [
  ...ALLOW_EVERYTHING_CLASSES,
  "publish",
  "destructive",
  "account",
  "people",
];
/**
 * Spending money: no grant, mode, window or persona covers it; Will approves each action.
 * @public
 */
export const NEVER_COVERED_CLASSES: ReadonlyArray<RiskClass> = ["money"];

/** @public */
export function classesForMode(mode: ApprovalMode): ReadonlyArray<RiskClass> {
  return mode === "yolo" ? YOLO_CLASSES : ALLOW_EVERYTHING_CLASSES;
}

/** @public */
export const APPROVAL_WINDOW_KINDS = ["hour", "day", "run", "always"] as const;
export const ApprovalWindowKind = Schema.Literals(APPROVAL_WINDOW_KINDS);
export type ApprovalWindowKind = typeof ApprovalWindowKind.Type;
/** @public */
export const APPROVAL_HOUR_MS = 3_600_000;

export const ApprovalWindow = Schema.Union([
  Schema.TaggedStruct("Hour", { until: IsoDateTime }),
  /** "Allow today": until local midnight on the device that granted it. */
  Schema.TaggedStruct("Day", { until: IsoDateTime }),
  Schema.TaggedStruct("Run", { runId: AgentRunId }),
  Schema.TaggedStruct("Always", {}),
]);
export type ApprovalWindow = typeof ApprovalWindow.Type;

export const ApprovalAgentScope = Schema.Union([
  Schema.TaggedStruct("AllAgents", {}),
  Schema.TaggedStruct("Agent", { agent: AgentKey }),
  Schema.TaggedStruct("Persona", { personaId: PersonaId }),
]);
export type ApprovalAgentScope = typeof ApprovalAgentScope.Type;

export const ApprovalSiteScope = Schema.Union([
  Schema.TaggedStruct("AllSites", {}),
  Schema.TaggedStruct("Sites", {
    origins: Schema.Array(OriginPattern).check(Schema.isMinLength(1)),
  }),
]);
export type ApprovalSiteScope = typeof ApprovalSiteScope.Type;

export const ApprovalCoverage = Schema.Union([
  Schema.TaggedStruct("Mode", { mode: ApprovalMode }),
  Schema.TaggedStruct("Classes", { classes: Schema.Array(RiskClass).check(Schema.isMinLength(1)) }),
  /** One action: a tool, optionally one operation of it. */
  Schema.TaggedStruct("Action", {
    toolName: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    operation: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  }),
]);
export type ApprovalCoverage = typeof ApprovalCoverage.Type;

export const ApprovalDevice = Schema.Literals(["browser", "t3", "phone"]);
export type ApprovalDevice = typeof ApprovalDevice.Type;

export const ApprovalGrant = Schema.Struct({
  id: ApprovalGrantId,
  /** `refuse` rules win over every allow. */
  effect: Schema.Literals(["allow", "refuse"]),
  agent: ApprovalAgentScope,
  site: ApprovalSiteScope,
  coverage: ApprovalCoverage,
  window: ApprovalWindow,
  createdAt: IsoDateTime,
  createdOn: ApprovalDevice,
  revokedAt: Schema.NullOr(IsoDateTime),
});
export type ApprovalGrant = typeof ApprovalGrant.Type;

/** Who a `people` action reaches. Unknown counts as a customer. */
export const PeopleRecipientKind = Schema.Literals(["self", "team", "customer", "unknown"]);
export type PeopleRecipientKind = typeof PeopleRecipientKind.Type;

export const ApprovalSettings = Schema.Struct({
  /**
   * YOLO and messages to people: self and team are covered unless `ask`. `confirm-customers` (the
   * default, Will 2026-11-17) gives customers one inline Send click outside the approval queue.
   * Allow everything still asks for customers; money asks in every mode.
   */
  yoloPeople: Schema.Literals(["confirm-customers", "ask-customers", "ask"]),
  /** Default end of an "Allow everything" or YOLO button press when Will picks no time. */
  modeDefaultWindow: Schema.Literals(["hour", "day"]),
  /**
   * Hosts where `browser_script_write` counts as an ordinary change, so Allow everything covers
   * it: a host name, `*.` for its subdomains, any scheme and port. Unset means the defaults.
   */
  scriptsAllowed: Schema.optionalKey(
    Schema.Array(
      TrimmedNonEmptyString.check(Schema.isMaxLength(253)).check(
        Schema.isPattern(/^(\*\.)?[A-Za-z0-9.:[\]_-]+$/),
      ),
    ).check(Schema.isMaxLength(200)),
  ),
});
export type ApprovalSettings = typeof ApprovalSettings.Type;

/**
 * Settings as stored, brought up to the current schema. "Send every message" (`yoloPeople:
 * "allow"`) is gone: YOLO customer messages always get one confirm, so a saved value becomes the
 * default.
 */
export function migrateApprovalSettings(stored: unknown): unknown {
  if (typeof stored !== "object" || stored === null) return stored;
  const record = stored as Record<string, unknown>;
  return record["yoloPeople"] === "allow" ? { ...record, yoloPeople: "confirm-customers" } : record;
}

/** Default local development hosts for script execution: loopback and local dev domains. */
const DEFAULT_SCRIPTS_ALLOWED: ReadonlyArray<string> = [
  "localhost",
  "*.localhost",
  "127.0.0.1",
  "[::1]",
  "*.local",
  "*.test",
];

/** @public */
export const DEFAULT_APPROVAL_SETTINGS: ApprovalSettings = {
  yoloPeople: "confirm-customers",
  modeDefaultWindow: "day",
  scriptsAllowed: DEFAULT_SCRIPTS_ALLOWED,
};

/** Whether a page's origin is on the scripts-allowed list. */
export function scriptsAllowedOn(settings: ApprovalSettings, origin: string | null): boolean {
  if (origin === null) return false;
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (settings.scriptsAllowed ?? DEFAULT_SCRIPTS_ALLOWED).some((entry) => {
    const pattern = entry.toLowerCase();
    return pattern.startsWith("*.")
      ? host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1
      : host === pattern;
  });
}

/**
 * A message that may reach a customer: an unknown recipient counts as one. No reusable grant
 * covers it; only YOLO's own setting decides it, one message at a time.
 */
function isCustomerMessage(
  risk: RiskClass,
  recipient: PeopleRecipientKind | null | undefined,
): boolean {
  return risk === "people" && recipient !== "self" && recipient !== "team";
}

/**
 * The windows an approval card offers. Money and customer messages offer none: each approval is
 * for that one action, with the recipients and text the card shows.
 */
export function offeredWindowsFor(
  risk: RiskClass,
  recipient: PeopleRecipientKind | null = "team",
): ReadonlyArray<ApprovalWindowKind> {
  return NEVER_COVERED_CLASSES.includes(risk) || isCustomerMessage(risk, recipient)
    ? []
    : APPROVAL_WINDOW_KINDS;
}

export const ApprovalRequest = Schema.Struct({
  id: AgentApprovalRequestId,
  action: AgentAction,
  recipient: Schema.NullOr(PeopleRecipientKind),
  /** The persona the action ran under, so a later grant change re-decides it with the same policy. */
  personaId: Schema.optionalKey(Schema.NullOr(PersonaId)),
  /**
   * A YOLO customer message: shown as an inline "Send to <recipient>?" card with one click or
   * Enter (several can be sent together), never in the approval queue and never with a window.
   */
  confirm: Schema.optionalKey(Schema.Boolean),
  offeredWindows: Schema.Array(ApprovalWindowKind),
  requestedAt: IsoDateTime,
  /** Nothing waits forever; an unanswered request is denied at this time. */
  expiresAt: IsoDateTime,
});
export type ApprovalRequest = typeof ApprovalRequest.Type;

export const ApprovalAnswer = Schema.Struct({
  requestId: AgentApprovalRequestId,
  verdict: Schema.Literals(["approve", "deny"]),
  window: Schema.Union([Schema.Literal("once"), ApprovalWindowKind]),
  agentScope: Schema.Literals(["this-agent", "all-agents"]),
  siteScope: Schema.Literals(["this-site", "all-sites"]),
  answeredOn: ApprovalDevice,
});
export type ApprovalAnswer = typeof ApprovalAnswer.Type;

/** A money or customer-message approval is for that one action only; any window is refused. */
export function isAnswerPermitted(
  risk: RiskClass,
  answer: ApprovalAnswer,
  confirm = false,
  recipient: PeopleRecipientKind | null = "team",
  askEachTime = false,
): boolean {
  if (answer.verdict === "deny") return true;
  if (confirm || askEachTime) return answer.window === "once";
  return answer.window === "once" || offeredWindowsFor(risk, recipient).includes(answer.window);
}

export const StartModeInput = Schema.Struct({
  mode: ApprovalMode,
  agent: ApprovalAgentScope,
  site: ApprovalSiteScope,
  window: ApprovalWindow,
});
export type StartModeInput = typeof StartModeInput.Type;

export const ListApprovalsResult = Schema.Struct({
  grants: Schema.Array(ApprovalGrant),
  pending: Schema.Array(ApprovalRequest),
  settings: ApprovalSettings,
});
export type ListApprovalsResult = typeof ListApprovalsResult.Type;

export const RevokeGrantInput = Schema.Struct({ grantId: ApprovalGrantId });
export type RevokeGrantInput = typeof RevokeGrantInput.Type;

/** @public */
export const APPROVALS_HTTP_PREFIX = "/api/slp-browser/approvals";

export const APPROVALS_AREA = defineArea({
  area: "approvals",
  methods: {
    list: { input: Schema.Void, output: ListApprovalsResult },
    answer: { input: ApprovalAnswer, output: Schema.Void },
    startMode: { input: StartModeInput, output: ApprovalGrant },
    revoke: { input: RevokeGrantInput, output: Schema.Void },
    endAllWindows: { input: Schema.Void, output: Schema.Void },
    updateSettings: { input: ApprovalSettings, output: Schema.Void },
  },
  events: {
    requested: ApprovalRequest,
    settled: Schema.Struct({ requestId: AgentApprovalRequestId }),
    grantsChanged: Schema.Struct({ revision: PositiveInt }),
  },
});

export interface ApprovalContext {
  readonly grants: ReadonlyArray<ApprovalGrant>;
  readonly settings: ApprovalSettings;
  /** Epoch milliseconds. */
  readonly nowMs: number;
  /** The persona the acting agent runs as, for persona-scoped grants. */
  readonly personaId: PersonaId | null;
  /** Who a `people` action reaches. */
  readonly recipient: PeopleRecipientKind | null;
}

/** @public */
export function grantIsLive(
  grant: ApprovalGrant,
  nowMs: number,
  runId: AgentRunId | null,
): boolean {
  if (grant.revokedAt !== null) return false;
  switch (grant.window._tag) {
    case "Hour":
    case "Day":
      return Date.parse(grant.window.until) > nowMs;
    case "Run":
      return runId !== null && grant.window.runId === runId;
    case "Always":
      return true;
  }
}

const actionOrigin = (action: AgentAction): string | null => {
  switch (action.target._tag) {
    case "Tab":
      return action.target.origin;
    case "SiteTool":
      return action.target.origin;
    default:
      return null;
  }
};

const agentScopeCovers = (
  scope: ApprovalAgentScope,
  action: AgentAction,
  personaId: PersonaId | null,
) =>
  scope._tag === "AllAgents" ||
  (scope._tag === "Agent" && scope.agent === action.agent) ||
  (scope._tag === "Persona" && personaId !== null && scope.personaId === personaId);

const siteScopeCovers = (scope: ApprovalSiteScope, origin: string | null) =>
  scope._tag === "AllSites" ||
  (origin !== null && scope.origins.some((pattern) => originMatches(pattern, origin)));

const coverageCovers = (
  coverage: ApprovalCoverage,
  action: AgentAction,
  context: ApprovalContext,
): boolean => {
  switch (coverage._tag) {
    case "Mode": {
      if (!classesForMode(coverage.mode).includes(action.risk)) return false;
      if (action.risk !== "people") return true;
      const recipient = context.recipient ?? "unknown";
      if (context.settings.yoloPeople === "ask") return false;
      return isOwnSide(recipient);
    }
    case "Classes":
      return coverage.classes.includes(action.risk);
    case "Action":
      return (
        coverage.toolName === action.toolName &&
        (coverage.operation === null || coverage.operation === action.operation)
      );
  }
};

const isOwnSide = (recipient: PeopleRecipientKind) => recipient === "self" || recipient === "team";

/** A live YOLO grant for this agent and site, whatever Will's message setting says. */
const liveYoloGrant = (action: AgentAction, context: ApprovalContext) =>
  context.grants.find(
    (grant) =>
      grant.effect === "allow" &&
      grant.coverage._tag === "Mode" &&
      grant.coverage.mode === "yolo" &&
      grantIsLive(grant, context.nowMs, action.runId) &&
      agentScopeCovers(grant.agent, action, context.personaId) &&
      siteScopeCovers(grant.site, actionOrigin(action)),
  );

/**
 * The customer-message floor, ahead of every reusable allow: only YOLO decides a message that may
 * reach a customer, and at most with one inline confirm (`confirm-customers`). Every other case
 * asks for this message alone. Action, class and Allow everything grants never cover it.
 */
const customerMessageDecision = (action: AgentAction, context: ApprovalContext): ActionDecision => {
  const yolo = liveYoloGrant(action, context);
  if (yolo !== undefined && context.settings.yoloPeople === "confirm-customers")
    return { verdict: "ask", reason: "confirm-customer-message", grantId: yolo.id };
  return { verdict: "ask", reason: "always-ask", grantId: null };
};

const grantMatches = (grant: ApprovalGrant, action: AgentAction, context: ApprovalContext) =>
  grantIsLive(grant, context.nowMs, action.runId) &&
  agentScopeCovers(grant.agent, action, context.personaId) &&
  siteScopeCovers(grant.site, actionOrigin(action)) &&
  coverageCovers(grant.coverage, action, context);

/**
 * The reference ledger decision. Money always asks; refuse rules win; a message that may reach a
 * customer is decided by YOLO alone (one inline confirm by default); then grants; then defaults.
 */
export function decideApproval(action: AgentAction, context: ApprovalContext): ActionDecision {
  if (NEVER_COVERED_CLASSES.includes(action.risk)) {
    return { verdict: "ask", reason: "money-always-asks", grantId: null };
  }
  const refusal = context.grants.find(
    (grant) => grant.effect === "refuse" && grantMatches(grant, action, context),
  );
  if (refusal !== undefined) {
    return { verdict: "refuse", reason: "refused-by-rule", grantId: refusal.id };
  }
  const origin = actionOrigin(action);
  const writes = riskRank(action.risk) >= riskRank("submit");
  if (
    writes &&
    origin !== null &&
    action.declaredOrigins.length > 0 &&
    !action.declaredOrigins.some((pattern) => originMatches(pattern, origin))
  ) {
    return { verdict: "ask", reason: "outside-declared-origins", grantId: null };
  }
  if (action.askEachTime === true) {
    return { verdict: "ask", reason: "always-ask", grantId: null };
  }
  if (DEFAULT_ALLOWED_RISK_CLASSES.includes(action.risk)) {
    return { verdict: "allow", reason: "default-allow", grantId: null };
  }
  if (isCustomerMessage(action.risk, context.recipient)) {
    return customerMessageDecision(action, context);
  }
  const grant = context.grants.find(
    (candidate) => candidate.effect === "allow" && grantMatches(candidate, action, context),
  );
  if (grant !== undefined) {
    return { verdict: "allow", reason: "covered-by-grant", grantId: grant.id };
  }
  return {
    verdict: "ask",
    reason: action.risk === "submit" ? "no-grant" : "always-ask",
    grantId: null,
  };
}
