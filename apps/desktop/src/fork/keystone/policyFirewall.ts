import {
  computeOperationHash,
  computePolicyRevision,
  deriveApprovalGrantId,
  isOriginHardBlockedHost,
  matchesPolicyRulePattern,
  parsePolicyRulePattern,
  parsePolicyTargetUrl,
} from "@t3tools/shared/keystonePolicy";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";

import type {
  ConsumedApprovalGrant,
  IsoDateTime,
  PendingApprovalPrompt,
  PolicyActionKind,
  PolicyEvaluationRequest,
  PolicyEvaluationResult,
  PolicyKillSwitchState,
  PolicyMode,
  PolicyRule,
} from "@t3tools/contracts";

import type { SlpBrowserConnection } from "../browser/store/BrowserStore.ts";

/**
 * Default hard-blocked origins: password managers, authenticators, banks, brokerages, crypto
 * exchanges, and payment checkouts. Wildcard rules never override these defaults.
 */
const DEFAULT_HARD_BLOCKED_ORIGINS: ReadonlyArray<string> = [
  "1password.com",
  "bitwarden.com",
  "dashlane.com",
  "lastpass.com",
  "keepersecurity.com",
  "nordpass.com",
  "authy.com",
  "duo.com",
  "chase.com",
  "wellsfargo.com",
  "bankofamerica.com",
  "citi.com",
  "americanexpress.com",
  "capitalone.com",
  "schwab.com",
  "fidelity.com",
  "vanguard.com",
  "paypal.com",
  "venmo.com",
  "cash.app",
  "coinbase.com",
  "kraken.com",
  "stripe.com",
  "mercury.com",
  "brex.com",
  "ramp.com",
  "wise.com",
  "plaid.com",
];

const DEFAULT_SENSITIVE_CONTROL_KEYWORDS: ReadonlyArray<string> = [
  "pay",
  "transfer",
  "wire",
  "send money",
  "confirm purchase",
  "place order",
  "checkout",
  "charge",
  "refund",
  "delete account",
  "close account",
  "revoke",
  "deactivate",
  "factory reset",
  "uninstall",
  "authorize payment",
];

const POLICY_SCHEMA = `
CREATE TABLE IF NOT EXISTS keystone_policy_rules (
  id TEXT PRIMARY KEY,
  origin_pattern TEXT NOT NULL,
  action TEXT NOT NULL,
  mode TEXT NOT NULL,
  reason TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS keystone_kill_switch (
  key TEXT PRIMARY KEY,
  payload TEXT NOT NULL
);
`;

const nowIso = (): IsoDateTime => DateTime.formatIso(DateTime.nowUnsafe()) as IsoDateTime;

const APPROVAL_TOKEN_TTL_MS = 5 * 60_000;

interface IssuedApprovalToken {
  readonly origin: string;
  readonly action: PolicyActionKind;
  readonly target: string;
  readonly operationHash: string;
  readonly sessionId: string | null;
  readonly expiresAtMs: number;
}

export interface PolicyFirewallOptions {
  readonly db?: SlpBrowserConnection;
  readonly hardBlockedOrigins?: ReadonlyArray<string>;
  readonly sensitiveControlKeywords?: ReadonlyArray<string>;
}

interface RuleRow {
  readonly id: string;
  readonly origin_pattern: string;
  readonly action: string;
  readonly mode: string;
  readonly reason: string;
  readonly updated_at: string;
}

export interface ResolvedApprovalDecision {
  readonly prompt: PendingApprovalPrompt;
  readonly approvalToken: string | null;
  readonly revoked: boolean;
}

/** Browser Policy Firewall with hard-blocked defaults, money gates, and instant kill-switch. */
export class PolicyFirewall {
  private readonly db: SlpBrowserConnection | null;
  private readonly hardBlockedOrigins: ReadonlyArray<string>;
  private readonly sensitiveKeywords: ReadonlyArray<string>;
  private readonly rules = new Map<string, PolicyRule>();
  private readonly pendingApprovals = new Map<string, PendingApprovalPrompt>();
  private readonly issuedTokens = new Map<string, IssuedApprovalToken>();
  private killSwitch: PolicyKillSwitchState = {
    globalRevoked: false,
    revokedSessions: [],
    reason: null,
    updatedAt: nowIso(),
  };

  constructor(options: PolicyFirewallOptions = {}) {
    this.db = options.db ?? null;
    this.hardBlockedOrigins = options.hardBlockedOrigins ?? DEFAULT_HARD_BLOCKED_ORIGINS;
    this.sensitiveKeywords = options.sensitiveControlKeywords ?? DEFAULT_SENSITIVE_CONTROL_KEYWORDS;

    if (this.db !== null) {
      this.db.exec(POLICY_SCHEMA);
      this.loadFromDb();
    }
  }

  private loadFromDb(): void {
    if (this.db === null) return;
    const ruleRows = this.db
      .prepare(
        "SELECT id, origin_pattern, action, mode, reason, updated_at FROM keystone_policy_rules",
      )
      .all() as unknown as ReadonlyArray<RuleRow>;
    for (const row of ruleRows) {
      this.rules.set(row.id, {
        id: row.id,
        originPattern: row.origin_pattern,
        action: row.action as PolicyRule["action"],
        mode: row.mode as PolicyMode,
        reason: row.reason,
        builtIn: false,
        updatedAt: row.updated_at as IsoDateTime,
      });
    }
    const ksRow = this.db
      .prepare("SELECT payload FROM keystone_kill_switch WHERE key = 'state'")
      .get() as { payload: string } | undefined;
    if (ksRow !== undefined) {
      this.killSwitch = JSON.parse(ksRow.payload) as PolicyKillSwitchState;
    }
  }

  private persistKillSwitch(): void {
    if (this.db === null) return;
    this.db
      .prepare(
        `INSERT INTO keystone_kill_switch (key, payload) VALUES ('state', ?)
         ON CONFLICT(key) DO UPDATE SET payload = excluded.payload`,
      )
      .run(JSON.stringify(this.killSwitch));
  }

  isOriginHardBlocked(origin: string): boolean {
    const parsed = parsePolicyTargetUrl(origin);
    if (!parsed.ok) return false;
    return isOriginHardBlockedHost(parsed.host, this.hardBlockedOrigins);
  }

  getKillSwitchState(): PolicyKillSwitchState {
    return this.killSwitch;
  }

  triggerKillSwitch(input?: {
    readonly sessionId?: string | undefined;
    readonly reason?: string | undefined;
  }): PolicyKillSwitchState {
    const updatedAt = nowIso();
    if (input?.sessionId !== undefined) {
      this.killSwitch = {
        globalRevoked: this.killSwitch.globalRevoked,
        revokedSessions: [...new Set([...this.killSwitch.revokedSessions, input.sessionId])],
        reason: input.reason ?? this.killSwitch.reason ?? "Session stopped by user.",
        updatedAt,
      };
      for (const [id, prompt] of this.pendingApprovals.entries()) {
        if (prompt.sessionId === input.sessionId) this.pendingApprovals.delete(id);
      }
      for (const [token, grant] of this.issuedTokens.entries()) {
        if (grant.sessionId === input.sessionId) this.issuedTokens.delete(token);
      }
    } else {
      this.killSwitch = {
        globalRevoked: true,
        revokedSessions: this.killSwitch.revokedSessions,
        reason: input?.reason ?? "Stopped all agent actions.",
        updatedAt,
      };
      this.pendingApprovals.clear();
      this.issuedTokens.clear();
    }
    this.persistKillSwitch();
    return this.killSwitch;
  }

  revokeAll(reason = "Stopped all agent actions."): PolicyKillSwitchState {
    return this.triggerKillSwitch({ reason });
  }

  resetKillSwitch(input?: { readonly sessionId?: string | undefined }): PolicyKillSwitchState {
    const updatedAt = nowIso();
    if (input?.sessionId !== undefined) {
      this.killSwitch = {
        globalRevoked: this.killSwitch.globalRevoked,
        revokedSessions: this.killSwitch.revokedSessions.filter(
          (entry) => entry !== input.sessionId,
        ),
        reason: this.killSwitch.reason,
        updatedAt,
      };
    } else {
      this.killSwitch = {
        globalRevoked: false,
        revokedSessions: [],
        reason: null,
        updatedAt,
      };
    }
    this.persistKillSwitch();
    return this.killSwitch;
  }

  setRule(input: {
    readonly id?: string | undefined;
    readonly originPattern: string;
    readonly action: PolicyActionKind | "*";
    readonly mode: PolicyMode;
    readonly reason?: string | undefined;
  }): PolicyRule {
    const id = input.id ?? `rule_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16)}`;
    const rule: PolicyRule = {
      id,
      originPattern: input.originPattern.trim(),
      action: input.action,
      mode: input.mode,
      reason:
        input.reason?.trim() ||
        `Policy rule sets ${input.action} on ${input.originPattern} to ${input.mode}.`,
      builtIn: false,
      updatedAt: nowIso(),
    };
    this.rules.set(id, rule);
    if (this.db !== null) {
      this.db
        .prepare(
          `INSERT INTO keystone_policy_rules (id, origin_pattern, action, mode, reason, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             origin_pattern = excluded.origin_pattern,
             action = excluded.action,
             mode = excluded.mode,
             reason = excluded.reason,
             updated_at = excluded.updated_at`,
        )
        .run(rule.id, rule.originPattern, rule.action, rule.mode, rule.reason, rule.updatedAt);
    }
    return rule;
  }

  listRules(): ReadonlyArray<PolicyRule> {
    const builtIns: ReadonlyArray<PolicyRule> = this.hardBlockedOrigins.map((domain) => ({
      id: `builtin:block:${domain}`,
      originPattern: domain,
      action: "*",
      mode: "deny",
      reason: `${domain} is blocked by default for banking, payment, or password safety.`,
      builtIn: true,
      updatedAt: this.killSwitch.updatedAt,
    }));
    return [...this.rules.values(), ...builtIns];
  }

  enqueueApproval(input: {
    readonly sessionId?: string | null;
    readonly agentId: string;
    readonly origin: string;
    readonly action: PolicyActionKind;
    readonly summary: string;
    readonly targetLabel?: string | null;
    readonly target?: string | null;
    readonly operationHash?: string | null;
    readonly amountLabel?: string | null;
  }): PendingApprovalPrompt {
    const parsedOrigin = parsePolicyTargetUrl(input.origin);
    const canonicalOrigin = parsedOrigin.ok ? parsedOrigin.origin : input.origin.trim();
    const normalizedTarget = input.target ?? input.targetLabel ?? "";
    let operationHash: string;
    if (input.operationHash !== undefined) {
      const trimmedOpHash =
        typeof input.operationHash === "string" ? input.operationHash.trim() : "";
      if (trimmedOpHash.length === 0) {
        throw new Error("operationHash must be a non-empty string when explicitly provided.");
      }
      operationHash = trimmedOpHash;
    } else {
      operationHash = computeOperationHash({
        origin: canonicalOrigin,
        action: input.action,
        target: normalizedTarget,
      });
    }
    const prompt: PendingApprovalPrompt = {
      id: `appr_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16)}`,
      sessionId: input.sessionId ?? null,
      agentId: input.agentId,
      origin: canonicalOrigin,
      action: input.action,
      summary: input.summary,
      targetLabel: input.targetLabel ?? null,
      target: normalizedTarget,
      operationHash,
      ...(input.amountLabel !== undefined ? { amountLabel: input.amountLabel } : {}),
      createdAt: nowIso(),
    };
    this.pendingApprovals.set(prompt.id, prompt);
    return prompt;
  }

  resolveApproval(id: string, approved = true): ResolvedApprovalDecision | null {
    const prompt = this.pendingApprovals.get(id) ?? null;
    if (prompt === null) return null;
    this.pendingApprovals.delete(id);

    const sessionRevoked =
      prompt.sessionId !== null && this.killSwitch.revokedSessions.includes(prompt.sessionId);
    if (this.killSwitch.globalRevoked || sessionRevoked) {
      return { prompt, approvalToken: null, revoked: true };
    }

    if (!approved) {
      return { prompt, approvalToken: null, revoked: false };
    }

    const boundOpHash = prompt.operationHash?.trim() ?? "";
    if (boundOpHash.length === 0) {
      return { prompt, approvalToken: null, revoked: false };
    }

    const approvalToken = `aprt_${SecureRandom.uuidV4Unsafe().replaceAll("-", "")}`;
    this.issuedTokens.set(approvalToken, {
      origin: prompt.origin,
      action: prompt.action,
      target: prompt.target ?? prompt.targetLabel ?? "",
      operationHash: boundOpHash,
      sessionId: prompt.sessionId,
      expiresAtMs: DateTime.toEpochMillis(DateTime.nowUnsafe()) + APPROVAL_TOKEN_TTL_MS,
    });
    return { prompt, approvalToken, revoked: false };
  }

  listPendingApprovals(): ReadonlyArray<PendingApprovalPrompt> {
    return [...this.pendingApprovals.values()];
  }

  private findBestRule(
    parsedTarget: ReturnType<typeof parsePolicyTargetUrl> & { readonly ok: true },
    action: PolicyActionKind,
  ): PolicyRule | null {
    let best: { readonly rule: PolicyRule; readonly rank: number } | null = null;
    for (const rule of this.rules.values()) {
      if (rule.action !== "*" && rule.action !== action) continue;
      if (!matchesPolicyRulePattern(parsedTarget, rule.originPattern)) continue;
      const parsedPattern = parsePolicyRulePattern(rule.originPattern);
      const hostRank =
        parsedPattern?.kind === "exact" ? 4 : parsedPattern?.kind === "wildcard" ? 2 : 1;
      const actionRank = rule.action === action ? 2 : 1;
      const modeRank = rule.mode === "deny" ? 3 : rule.mode === "approve" ? 2 : 1;
      const rank = hostRank * 100 + actionRank * 10 + modeRank;
      if (best === null || rank > best.rank) {
        best = { rule, rank };
      }
    }
    return best?.rule ?? null;
  }

  private consumeApprovalToken(input: {
    readonly token: string | undefined;
    readonly canonicalOrigin: string;
    readonly action: PolicyActionKind;
    readonly target: string;
    readonly operationHash: string | undefined;
    readonly sessionId: string | null;
  }): ConsumedApprovalGrant | null {
    if (input.token === undefined || input.token.trim().length === 0) return null;
    const grant = this.issuedTokens.get(input.token);
    if (grant === undefined) return null;
    const nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe());
    if (nowMs > grant.expiresAtMs) {
      this.issuedTokens.delete(input.token);
      return null;
    }
    if (grant.origin !== input.canonicalOrigin || grant.action !== input.action) {
      return null;
    }
    if (grant.target !== input.target) {
      return null;
    }
    if (grant.sessionId !== null && grant.sessionId !== input.sessionId) {
      return null;
    }
    const requestHash =
      input.operationHash !== undefined
        ? input.operationHash.trim()
        : computeOperationHash({
            origin: input.canonicalOrigin,
            action: input.action,
            target: input.target,
          });
    const storedOpHash = grant.operationHash.trim();
    if (storedOpHash.length === 0 || requestHash.length === 0 || requestHash !== storedOpHash) {
      return null;
    }
    this.issuedTokens.delete(input.token);
    return {
      grantId: deriveApprovalGrantId(input.token),
      origin: grant.origin,
      action: grant.action,
      operationHash: storedOpHash,
      sessionId: grant.sessionId,
    };
  }

  evaluate(request: PolicyEvaluationRequest): PolicyEvaluationResult {
    const policyRevision = computePolicyRevision({
      killSwitch: this.killSwitch,
      rules: [...this.rules.values()],
    });
    const sessionRevoked =
      request.sessionId !== undefined &&
      this.killSwitch.revokedSessions.includes(request.sessionId);

    if (this.killSwitch.globalRevoked || sessionRevoked) {
      return {
        decision: "deny",
        reason: this.killSwitch.reason ?? "Blocked because the kill-switch is active.",
        matchedRuleId: "builtin:kill-switch",
        hardBlocked: false,
        killSwitchActive: true,
        consumedGrant: null,
        policyRevision,
      };
    }

    const parsed = parsePolicyTargetUrl(request.origin);
    if (!parsed.ok) {
      return {
        decision: "deny",
        reason: parsed.reason,
        matchedRuleId: "builtin:invalid-origin",
        hardBlocked: false,
        killSwitchActive: false,
        consumedGrant: null,
        policyRevision,
      };
    }

    if (isOriginHardBlockedHost(parsed.host, this.hardBlockedOrigins)) {
      return {
        decision: "deny",
        reason: `Origin "${parsed.host}" is blocked by default for banking, payment, or password protection.`,
        matchedRuleId: `builtin:block:${parsed.host}`,
        hardBlocked: true,
        killSwitchActive: false,
        consumedGrant: null,
        policyRevision,
      };
    }

    const matchedRule = this.findBestRule(parsed, request.action);
    if (matchedRule !== null && matchedRule.mode === "deny") {
      return {
        decision: "deny",
        reason: matchedRule.reason,
        matchedRuleId: matchedRule.id,
        hardBlocked: false,
        killSwitchActive: false,
        consumedGrant: null,
        policyRevision,
      };
    }

    const requestTarget = request.target ?? request.targetLabel ?? "";
    const tryConsumeGrant = (): ConsumedApprovalGrant | null =>
      this.consumeApprovalToken({
        token: request.approvalToken,
        canonicalOrigin: parsed.origin,
        action: request.action,
        target: requestTarget,
        operationHash: request.operationHash,
        sessionId: request.sessionId ?? null,
      });

    if (parsed.requiresExplicitPolicy && matchedRule === null) {
      return {
        decision: "deny",
        reason: `Origin "${parsed.origin}" (${parsed.classificationReason ?? "restricted origin"}) requires an explicit policy rule.`,
        matchedRuleId: "builtin:local-or-ip",
        hardBlocked: false,
        killSwitchActive: false,
        consumedGrant: null,
        policyRevision,
      };
    }

    if (request.action === "money" || request.action === "secret") {
      const consumedGrant = tryConsumeGrant();
      if (consumedGrant !== null) {
        return {
          decision: "allow",
          reason: `Verified one-use approval token for ${request.action} action.`,
          matchedRuleId: `builtin:${request.action}`,
          hardBlocked: false,
          killSwitchActive: false,
          consumedGrant,
          policyRevision,
        };
      }
      return {
        decision: "approve",
        reason:
          request.action === "money"
            ? "Spending money requires explicit approval for every action."
            : "Handling a secret requires explicit approval.",
        matchedRuleId: `builtin:${request.action}`,
        hardBlocked: false,
        killSwitchActive: false,
        consumedGrant: null,
        policyRevision,
      };
    }

    if (request.targetLabel !== undefined && request.targetLabel.trim().length > 0) {
      const lower = request.targetLabel.toLowerCase();
      const matchedKeyword = this.sensitiveKeywords.find((keyword) =>
        lower.includes(keyword.toLowerCase()),
      );
      if (matchedKeyword !== undefined) {
        const consumedGrant = tryConsumeGrant();
        if (consumedGrant !== null) {
          return {
            decision: "allow",
            reason: `Verified one-use approval token for sensitive control "${matchedKeyword}".`,
            matchedRuleId: `builtin:keyword:${matchedKeyword}`,
            hardBlocked: false,
            killSwitchActive: false,
            consumedGrant,
            policyRevision,
          };
        }
        return {
          decision: "approve",
          reason: `Control matches sensitive action "${matchedKeyword}" and needs approval.`,
          matchedRuleId: `builtin:keyword:${matchedKeyword}`,
          hardBlocked: false,
          killSwitchActive: false,
          consumedGrant: null,
          policyRevision,
        };
      }
    }

    if (matchedRule !== null) {
      if (matchedRule.mode === "approve") {
        const consumedGrant = tryConsumeGrant();
        if (consumedGrant !== null) {
          return {
            decision: "allow",
            reason: `Verified one-use approval token for rule ${matchedRule.id}.`,
            matchedRuleId: matchedRule.id,
            hardBlocked: false,
            killSwitchActive: false,
            consumedGrant,
            policyRevision,
          };
        }
        return {
          decision: "approve",
          reason: matchedRule.reason,
          matchedRuleId: matchedRule.id,
          hardBlocked: false,
          killSwitchActive: false,
          consumedGrant: null,
          policyRevision,
        };
      }
      return {
        decision: matchedRule.mode,
        reason: matchedRule.reason,
        matchedRuleId: matchedRule.id,
        hardBlocked: false,
        killSwitchActive: false,
        consumedGrant: null,
        policyRevision,
      };
    }

    if (request.action === "read" || request.action === "navigate" || request.action === "teach") {
      return {
        decision: "allow",
        reason: "Permitted by policy firewall.",
        matchedRuleId: null,
        hardBlocked: false,
        killSwitchActive: false,
        consumedGrant: null,
        policyRevision,
      };
    }

    const consumedGrant = tryConsumeGrant();
    if (consumedGrant !== null) {
      return {
        decision: "allow",
        reason: "Verified one-use approval token.",
        matchedRuleId: null,
        hardBlocked: false,
        killSwitchActive: false,
        consumedGrant,
        policyRevision,
      };
    }

    return {
      decision: "approve",
      reason: `Action "${request.action}" on ${parsed.host} requires approval.`,
      matchedRuleId: null,
      hardBlocked: false,
      killSwitchActive: false,
      consumedGrant: null,
      policyRevision,
    };
  }
}
