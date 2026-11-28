// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Digest is effectful; audit rows are built synchronously.
import * as NodeCrypto from "node:crypto";

import {
  type AgentAuditOperation,
  type AgentAuditResult,
  AUDIT_IDENTIFIER_MAX_LENGTH,
  AUDIT_IDENTIFIER_PATTERN,
  AUDIT_ORIGIN_MAX_LENGTH,
  AUDIT_ORIGIN_PATTERN,
  BROWSER_TOOL_NAMES,
  type AgentPrincipal,
  type AgentPrincipalDisplay,
  type BrowserItemId,
  type BrowserToolName,
  type EnvironmentId,
  type OutsideClientId,
  type PreviewTabId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { AuditDraft } from "./auditDraft.ts";

/**
 * Every value an audit row takes from a client passes through here, so a row can hold only
 * enumerated codes, allowlisted labels, bounded identifiers and bare origins.
 */

const CLIENT_LABELS = [
  "Claude Code",
  "OpenCode",
  "OpenClaw",
  "DeepSeek",
  "MiniMax",
  "Codex",
  "Cursor",
  "Gemini",
  "Kimi",
  "Keystone",
  "VS Code",
  "Zed",
  "Claude",
  "Pi",
] as const;

const PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini",
  grok: "Grok",
  kimi: "Kimi",
  opencode: "OpenCode",
  pi: "Pi",
};

const knownClientLabel = (label: string) => {
  const normalized = label.trim().toLowerCase();
  return (
    CLIENT_LABELS.find(
      (candidate) =>
        normalized === candidate.toLowerCase() ||
        normalized.startsWith(`${candidate.toLowerCase()} `) ||
        normalized.startsWith(`${candidate.toLowerCase()}\n`),
    ) ?? "Outside agent"
  );
};

const auditPrincipalLabel = (
  principal: AgentPrincipal | undefined,
  display: AgentPrincipalDisplay | undefined,
) => {
  if (principal?._tag === "OutsideClient") return knownClientLabel(principal.clientName);
  if (principal?._tag === "Thread") {
    const provider = principal.providerInstanceId;
    return provider === null ? "Agent" : `${PROVIDER_LABELS[provider] ?? "Local"} agent`;
  }
  return display === undefined ? "You" : knownClientLabel(display.label);
};

export const OUTCOME_UNKNOWN_REASON = "outcome-unknown";
export const INTERRUPTED_REASON = "interrupted-may-have-taken-effect:stopped_by_user";

const KNOWN_AUDIT_REASONS = new Set([
  "already-lent",
  "audit_unavailable",
  "browser_unavailable",
  "caller-gone",
  "completed-before-stop",
  "human_control",
  "idle",
  "incomplete",
  "invalid_request",
  "item_not_found",
  "lease_moved",
  "lend_denied",
  "lend_timeout",
  "no_grant",
  "not_lent_to_caller",
  OUTCOME_UNKNOWN_REASON,
  "preview_closed",
  "read_only_lease",
  "reattached-active",
  "reattached-revoked",
  "reattached-stopped",
  "recovered",
  "resumed",
  "space_not_found",
  "stopped_by_user",
  "tab_asleep",
  "tab_gone",
  "unconfirmed-sign-in",
  "upstream_failure",
  "user",
  INTERRUPTED_REASON,
]);

export const auditReason = (reason: string | undefined) => {
  if (reason === undefined) return null;
  return KNOWN_AUDIT_REASONS.has(reason) ? reason : "upstream_failure";
};

const TOOL_NAMES: ReadonlySet<string> = new Set(BROWSER_TOOL_NAMES);

const auditToolName = (toolName: string | undefined): BrowserToolName | null =>
  toolName !== undefined && TOOL_NAMES.has(toolName) ? (toolName as BrowserToolName) : null;

/**
 * Keeps an identifier that is already short and plain; anything else becomes a stable digest,
 * so rows still correlate without storing text a client chose.
 */
const auditIdentifier = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  if (
    value.length > 0 &&
    value.length <= AUDIT_IDENTIFIER_MAX_LENGTH &&
    value.trim() === value &&
    AUDIT_IDENTIFIER_PATTERN.test(value)
  )
    return value;
  return `h:${NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 32)}`;
};

export const originOf = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const origin = parsed.origin;
    return origin.length <= AUDIT_ORIGIN_MAX_LENGTH && AUDIT_ORIGIN_PATTERN.test(origin)
      ? origin
      : null;
  } catch {
    return null;
  }
};

export interface AuditFields {
  readonly principal?: AgentPrincipal | undefined;
  readonly clientId?: string | null | undefined;
  readonly display?: AgentPrincipalDisplay | undefined;
  readonly environmentId?: string | null | undefined;
  readonly toolName?: string | undefined;
  readonly reason?: string | undefined;
  readonly itemId?: BrowserItemId | null | undefined;
  readonly url?: string | null | undefined;
  readonly tabId?: string | null | undefined;
  readonly actionClass?: "read" | "act" | undefined;
}

const principalThreadId = (principal: AgentPrincipal) =>
  principal._tag === "Thread" ? principal.threadId : principal.mirrorThreadId;

/** The only way an audit row is built from caller input. */
export const auditDraftOf = (input: {
  readonly key: string;
  readonly at: number;
  readonly operation: AgentAuditOperation;
  readonly result: AgentAuditResult;
  readonly fields: AuditFields;
}): AuditDraft => {
  const { fields } = input;
  const principal = fields.principal;
  const tabId = auditIdentifier(fields.tabId);
  return {
    key: input.key,
    at: DateTime.formatIso(DateTime.makeUnsafe(input.at)),
    operation: input.operation,
    toolName: auditToolName(fields.toolName),
    result: input.result,
    reason: auditReason(fields.reason),
    principalLabel: auditPrincipalLabel(principal, fields.display),
    environmentId: auditIdentifier(fields.environmentId) as EnvironmentId | null,
    threadId: auditIdentifier(
      principal === undefined ? null : principalThreadId(principal),
    ) as ThreadId | null,
    clientId: auditIdentifier(
      principal?._tag === "OutsideClient" ? principal.clientId : fields.clientId,
    ) as OutsideClientId | null,
    itemId: fields.itemId ?? null,
    origin: originOf(fields.url),
    ...(tabId === null ? {} : { tabId: tabId as PreviewTabId }),
    ...(fields.actionClass === undefined ? {} : { actionClass: fields.actionClass }),
  };
};
