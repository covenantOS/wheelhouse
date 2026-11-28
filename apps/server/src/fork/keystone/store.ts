import {
  computeOperationHash,
  computePolicyRevision,
  computeReceiptHash,
  DEFAULT_HARD_BLOCKED_ORIGINS,
  DEFAULT_SENSITIVE_CONTROL_KEYWORDS,
  deriveApprovalGrantId,
  evaluatePolicyCore,
  parsePolicyTargetUrl,
  projectSafeReceiptArgs,
  redactString as sharedRedactString,
  sanitizeUrlStrict,
} from "@t3tools/shared/keystonePolicy";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type {
  ActionReceipt,
  ConsumedApprovalGrant,
  IsoDateTime,
  PendingApprovalPrompt,
  PolicyActionKind,
  PolicyEvaluationRequest,
  PolicyEvaluationResult,
  PolicyKillSwitchState,
  PolicyMode,
  PolicyRule,
  ReceiptChainVerification,
  TeachKeystoneScript,
} from "@t3tools/contracts";

import { areaDatabasePath, openAreaSql, type AreaMigration } from "../areaDatabase.ts";

export const GENESIS_RECEIPT_HASH = "GENESIS";
const APPROVAL_TOKEN_TTL_MS = 5 * 60_000;

export const KEYSTONE_STORE_MIGRATIONS: ReadonlyArray<AreaMigration> = [
  {
    version: 1,
    sql: `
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
      CREATE TABLE IF NOT EXISTS keystone_action_receipts (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        timestamp TEXT NOT NULL,
        session_id TEXT,
        agent_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        action TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        decision TEXT NOT NULL,
        reason TEXT NOT NULL,
        args_redacted TEXT NOT NULL,
        ok INTEGER NOT NULL,
        error TEXT,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS keystone_receipts_ts ON keystone_action_receipts(timestamp DESC);
      CREATE TABLE IF NOT EXISTS keystone_taught_tools (
        name TEXT PRIMARY KEY,
        origin TEXT NOT NULL,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS keystone_receipt_checkpoint (
        id TEXT PRIMARY KEY CHECK (id = 'head'),
        last_sequence INTEGER NOT NULL,
        head_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS keystone_pending_approvals (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        agent_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        action TEXT NOT NULL,
        summary TEXT NOT NULL,
        target_label TEXT,
        target TEXT,
        operation_hash TEXT,
        amount_label TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS keystone_approval_tokens (
        token TEXT PRIMARY KEY,
        origin TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        operation_hash TEXT NOT NULL,
        session_id TEXT,
        expires_at_ms INTEGER NOT NULL
      );
    `,
  },
];

export class KeystoneStoreError extends Schema.TaggedError<KeystoneStoreError>()(
  "KeystoneStoreError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

const fail = (operation: string) => (cause: unknown) =>
  new KeystoneStoreError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

const EXTRA_SECRET_VALUE_PATTERNS: ReadonlyArray<RegExp> = [
  /\bBasic\s+[A-Za-z0-9+/=]{8,}\b/gi,
  /\bkb_[A-Za-z0-9]{16,}\b/g,
  /\b(?:sk_live|sk_test|pk_live|ghp|gho|xoxb|xoxp)_[A-Za-z0-9_-]{8,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /otpauth:\/\/\S+/gi,
];

const redactString = (raw: string): string => {
  let out = sharedRedactString(raw);
  for (const pattern of EXTRA_SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, "[REDACTED]");
  }
  return out.length > 240 ? `${out.slice(0, 240)}... (${out.length} chars)` : out;
};

const sanitizeOriginForReceipt = (rawOrigin: string): string => {
  const parsed = parsePolicyTargetUrl(rawOrigin);
  if (parsed.ok) return parsed.origin;
  const cleanedUrl = sanitizeUrlStrict(rawOrigin);
  if (cleanedUrl !== null) return cleanedUrl;
  return redactString(rawOrigin.split(/[?#]/)[0] ?? "");
};

export const redactReceiptArgs = (
  args: Readonly<Record<string, unknown>>,
): Record<string, unknown> => projectSafeReceiptArgs(args);

export interface AppendReceiptInput {
  readonly sessionId?: string | null | undefined;
  readonly agentId: string;
  readonly origin: string;
  readonly action: PolicyActionKind;
  readonly toolName: string;
  readonly decision: PolicyMode;
  readonly reason: string;
  readonly args?: Readonly<Record<string, unknown>> | undefined;
  readonly ok: boolean;
  readonly error?: string | null | undefined;
}

export interface UpsertPolicyRuleInput {
  readonly id?: string | undefined;
  readonly originPattern: string;
  readonly action: PolicyActionKind | "*";
  readonly mode: PolicyMode;
  readonly reason: string;
}

const UnknownJson = Schema.fromJsonString(Schema.Unknown);
const encodeJsonString = Schema.encodeSync(UnknownJson);
const decodeJsonString = Schema.decodeSync(UnknownJson);

interface RuleRow {
  readonly id: string;
  readonly origin_pattern: string;
  readonly action: string;
  readonly mode: string;
  readonly reason: string;
  readonly updated_at: string;
}

interface ReceiptRow {
  readonly sequence: number;
  readonly id: string;
  readonly timestamp: string;
  readonly session_id: string | null;
  readonly agent_id: string;
  readonly origin: string;
  readonly action: string;
  readonly tool_name: string;
  readonly decision: string;
  readonly reason: string;
  readonly args_redacted: string;
  readonly ok: number;
  readonly error: string | null;
  readonly prev_hash: string;
  readonly hash: string;
}

const rowToReceipt = (row: ReceiptRow): ActionReceipt => ({
  sequence: row.sequence,
  id: row.id,
  timestamp: row.timestamp as IsoDateTime,
  sessionId: row.session_id,
  agentId: row.agent_id,
  origin: row.origin,
  action: row.action as PolicyActionKind,
  toolName: row.tool_name,
  decision: row.decision as PolicyMode,
  reason: row.reason,
  argsRedacted: JSON.parse(row.args_redacted) as Record<string, unknown>,
  ok: row.ok === 1,
  error: row.error,
  prevHash: row.prev_hash,
  hash: row.hash,
});

const defaultKillSwitch = (nowIso: IsoDateTime): PolicyKillSwitchState => ({
  globalRevoked: false,
  revokedSessions: [],
  reason: null,
  updatedAt: nowIso,
});

export interface EnqueueApprovalInput {
  readonly sessionId?: string | null | undefined;
  readonly agentId: string;
  readonly origin: string;
  readonly action: PolicyActionKind;
  readonly summary: string;
  readonly targetLabel?: string | null | undefined;
  readonly target?: string | null | undefined;
  readonly operationHash?: string | null | undefined;
  readonly amountLabel?: string | null | undefined;
}

export interface ResolveApprovalResult {
  readonly ok: boolean;
  readonly approvalToken: string | null;
  readonly receipt: ActionReceipt | null;
}

export interface LegacyDesktopCutoverInput {
  readonly sourceId: string;
  readonly rules: ReadonlyArray<{
    readonly id: string;
    readonly originPattern: string;
    readonly action: PolicyActionKind | "*";
    readonly mode: PolicyMode;
    readonly reason: string;
    readonly updatedAt: IsoDateTime;
  }>;
  readonly killSwitch?: PolicyKillSwitchState | null | undefined;
}

export interface LegacyDesktopCutoverResult {
  readonly sourceId: string;
  readonly completed: boolean;
  readonly alreadyCompleted: boolean;
  readonly importedRuleCount: number;
  readonly killSwitchMerged: boolean;
}

export interface KeystoneStoreService {
  readonly listRules: (
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<PolicyRule>, KeystoneStoreError>;
  readonly upsertRule: (
    input: UpsertPolicyRuleInput,
  ) => Effect.Effect<PolicyRule, KeystoneStoreError>;
  readonly deleteRule: (id: string) => Effect.Effect<void, KeystoneStoreError>;
  readonly getKillSwitch: () => Effect.Effect<PolicyKillSwitchState, KeystoneStoreError>;
  /** Returns the persisted kill-switch state row, or null when no kill-switch state has ever been persisted. */
  readonly getPersistedKillSwitch: () => Effect.Effect<
    PolicyKillSwitchState | null,
    KeystoneStoreError
  >;
  readonly triggerKillSwitch: (input?: {
    readonly sessionId?: string | undefined;
    readonly reason?: string | undefined;
  }) => Effect.Effect<PolicyKillSwitchState, KeystoneStoreError>;
  readonly resetKillSwitch: (input?: {
    readonly sessionId?: string | undefined;
  }) => Effect.Effect<PolicyKillSwitchState, KeystoneStoreError>;
  readonly importLegacyDesktopState: (
    input: LegacyDesktopCutoverInput,
  ) => Effect.Effect<LegacyDesktopCutoverResult, KeystoneStoreError>;
  readonly evaluatePolicy: (
    input: PolicyEvaluationRequest,
  ) => Effect.Effect<
    { readonly result: PolicyEvaluationResult; readonly receipt: ActionReceipt },
    KeystoneStoreError
  >;
  readonly enqueueApproval: (
    input: EnqueueApprovalInput,
  ) => Effect.Effect<PendingApprovalPrompt, KeystoneStoreError>;
  readonly listPendingApprovals: (
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<PendingApprovalPrompt>, KeystoneStoreError>;
  readonly resolveApproval: (
    id: string,
    approved: boolean,
  ) => Effect.Effect<ResolveApprovalResult, KeystoneStoreError>;
  readonly appendReceipt: (
    input: AppendReceiptInput,
  ) => Effect.Effect<ActionReceipt, KeystoneStoreError>;
  readonly listReceipts: (
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<ActionReceipt>, KeystoneStoreError>;
  readonly getReceiptIntegritySummary: () => Effect.Effect<
    ReceiptChainVerification,
    KeystoneStoreError
  >;
  readonly verifyReceiptChain: () => Effect.Effect<ReceiptChainVerification, KeystoneStoreError>;
  readonly saveTaughtTool: (
    origin: string,
    script: TeachKeystoneScript,
  ) => Effect.Effect<void, KeystoneStoreError>;
  readonly listTaughtTools: () => Effect.Effect<
    ReadonlyArray<TeachKeystoneScript>,
    KeystoneStoreError
  >;
}

export class KeystoneStore extends Context.Service<KeystoneStore, KeystoneStoreService>()(
  "t3/fork/keystone/store/KeystoneStore",
) {}

const nowIso = (): Effect.Effect<IsoDateTime> =>
  DateTime.now.pipe(Effect.map((instant) => DateTime.formatIso(instant) as IsoDateTime));

export const MAX_ROUTINE_STATUS_LIMIT = 100;
const LEGACY_DESKTOP_CUTOVER_META_PREFIX = "legacy_desktop_cutover:keystone:";

export const makeKeystoneStore = (sql: SqlClient.SqlClient): KeystoneStoreService => {
  const listRules: KeystoneStoreService["listRules"] = Effect.fn("KeystoneStore.listRules")(
    function* (limit = MAX_ROUTINE_STATUS_LIMIT) {
      const capped = Math.max(1, Math.min(Math.floor(limit), MAX_ROUTINE_STATUS_LIMIT));
      const [rows, killSwitch] = yield* Effect.all([
        sql<RuleRow>`
          SELECT id, origin_pattern, action, mode, reason, updated_at
          FROM keystone_policy_rules ORDER BY updated_at DESC LIMIT ${capped}
        `,
        getKillSwitch(),
      ]);
      const userRules = rows.map((row): PolicyRule => ({
        id: row.id,
        originPattern: row.origin_pattern,
        action: row.action as PolicyRule["action"],
        mode: row.mode as PolicyMode,
        reason: row.reason,
        builtIn: false,
        updatedAt: row.updated_at as IsoDateTime,
      }));
      const builtIns = DEFAULT_HARD_BLOCKED_ORIGINS.map((domain): PolicyRule => ({
        id: `builtin:block:${domain}`,
        originPattern: domain,
        action: "*",
        mode: "deny",
        reason: `${domain} is blocked by default for banking, payment, or password safety.`,
        builtIn: true,
        updatedAt: killSwitch.updatedAt,
      }));
      return [...userRules, ...builtIns].slice(0, capped);
    },
    Effect.mapError(fail("listRules")),
  );

  const upsertRule: KeystoneStoreService["upsertRule"] = Effect.fn("KeystoneStore.upsertRule")(
    function* (input) {
      const id = input.id ?? `rule_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16)}`;
      const updatedAt = yield* nowIso();
      yield* sql`
        INSERT INTO keystone_policy_rules (id, origin_pattern, action, mode, reason, updated_at)
        VALUES (${id}, ${input.originPattern}, ${input.action}, ${input.mode}, ${input.reason}, ${updatedAt})
        ON CONFLICT(id) DO UPDATE SET
          origin_pattern = excluded.origin_pattern,
          action = excluded.action,
          mode = excluded.mode,
          reason = excluded.reason,
          updated_at = excluded.updated_at
      `;
      return {
        id,
        originPattern: input.originPattern,
        action: input.action,
        mode: input.mode,
        reason: input.reason,
        builtIn: false,
        updatedAt,
      };
    },
    Effect.mapError(fail("upsertRule")),
  );

  const deleteRule: KeystoneStoreService["deleteRule"] = Effect.fn("KeystoneStore.deleteRule")(
    function* (id) {
      yield* sql`DELETE FROM keystone_policy_rules WHERE id = ${id}`;
    },
    Effect.mapError(fail("deleteRule")),
  );

  const getPersistedKillSwitch: KeystoneStoreService["getPersistedKillSwitch"] = Effect.fn(
    "KeystoneStore.getPersistedKillSwitch",
  )(
    function* () {
      const rows = yield* sql<{ payload: string }>`
        SELECT payload FROM keystone_kill_switch WHERE key = 'state'
      `;
      if (rows[0] === undefined) return null;
      return decodeJsonString(rows[0].payload) as PolicyKillSwitchState;
    },
    Effect.mapError(fail("getPersistedKillSwitch")),
  );

  const getKillSwitch: KeystoneStoreService["getKillSwitch"] = Effect.fn(
    "KeystoneStore.getKillSwitch",
  )(
    function* () {
      const persisted = yield* getPersistedKillSwitch();
      if (persisted !== null) return persisted;
      return defaultKillSwitch(yield* nowIso());
    },
    Effect.mapError(fail("getKillSwitch")),
  );

  const saveKillSwitch = (state: PolicyKillSwitchState) =>
    sql`
      INSERT INTO keystone_kill_switch (key, payload) VALUES ('state', ${encodeJsonString(state)})
      ON CONFLICT(key) DO UPDATE SET payload = excluded.payload
    `;

  const triggerKillSwitch: KeystoneStoreService["triggerKillSwitch"] = Effect.fn(
    "KeystoneStore.triggerKillSwitch",
  )(
    function* (input) {
      const updatedAt = yield* nowIso();
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{ payload: string }>`
            SELECT payload FROM keystone_kill_switch WHERE key = 'state'
          `;
          const current =
            rows[0] !== undefined
              ? (decodeJsonString(rows[0].payload) as PolicyKillSwitchState)
              : defaultKillSwitch(updatedAt);
          const next: PolicyKillSwitchState =
            input?.sessionId !== undefined
              ? {
                  globalRevoked: current.globalRevoked,
                  revokedSessions: [...new Set([...current.revokedSessions, input.sessionId])],
                  reason: input.reason ?? current.reason ?? "Stopped by user.",
                  updatedAt,
                }
              : {
                  globalRevoked: true,
                  revokedSessions: current.revokedSessions,
                  reason: input?.reason ?? "Stopped all agents.",
                  updatedAt,
                };
          yield* saveKillSwitch(next);
          if (input?.sessionId !== undefined) {
            yield* sql`DELETE FROM keystone_pending_approvals WHERE session_id = ${input.sessionId}`;
            yield* sql`DELETE FROM keystone_approval_tokens WHERE session_id = ${input.sessionId}`;
          } else {
            yield* sql`DELETE FROM keystone_pending_approvals`;
            yield* sql`DELETE FROM keystone_approval_tokens`;
          }
          return next;
        }),
      );
    },
    Effect.mapError(fail("triggerKillSwitch")),
  );

  const resetKillSwitch: KeystoneStoreService["resetKillSwitch"] = Effect.fn(
    "KeystoneStore.resetKillSwitch",
  )(
    function* (input) {
      const current = yield* getKillSwitch();
      const updatedAt = yield* nowIso();
      const next: PolicyKillSwitchState =
        input?.sessionId !== undefined
          ? {
              globalRevoked: current.globalRevoked,
              revokedSessions: current.revokedSessions.filter((item) => item !== input.sessionId),
              reason: current.reason,
              updatedAt,
            }
          : {
              globalRevoked: false,
              revokedSessions: [],
              reason: null,
              updatedAt,
            };
      yield* saveKillSwitch(next);
      return next;
    },
    Effect.mapError(fail("resetKillSwitch")),
  );

  const importLegacyDesktopState: KeystoneStoreService["importLegacyDesktopState"] = Effect.fn(
    "KeystoneStore.importLegacyDesktopState",
  )(
    function* (input) {
      const sourceId = input.sourceId.trim();
      if (sourceId.length === 0) {
        return yield* new KeystoneStoreError({
          operation: "importLegacyDesktopState",
          message: "Legacy desktop cutover requires a non-empty sourceId.",
        });
      }
      const timestamp = yield* nowIso();
      const markerKey = `${LEGACY_DESKTOP_CUTOVER_META_PREFIX}${sourceId}`;
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`CREATE TABLE IF NOT EXISTS area_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
          const markerRows = yield* sql<{ value: string }>`
            SELECT value FROM area_meta WHERE key = ${markerKey}
          `;
          if (markerRows[0]?.value === "done") {
            return {
              sourceId,
              completed: true,
              alreadyCompleted: true,
              importedRuleCount: 0,
              killSwitchMerged: false,
            } satisfies LegacyDesktopCutoverResult;
          }

          let importedRuleCount = 0;
          for (const rule of input.rules) {
            const existingRows = yield* sql<{
              id: string;
              origin_pattern: string;
              action: string;
              mode: string;
            }>`
              SELECT id, origin_pattern, action, mode FROM keystone_policy_rules WHERE id = ${rule.id}
            `;
            const existing = existingRows[0];
            if (existing === undefined) {
              yield* sql`
                INSERT INTO keystone_policy_rules (id, origin_pattern, action, mode, reason, updated_at)
                VALUES (${rule.id}, ${rule.originPattern}, ${rule.action}, ${rule.mode}, ${rule.reason}, ${rule.updatedAt})
              `;
              importedRuleCount += 1;
            } else if (
              existing.origin_pattern !== rule.originPattern ||
              existing.action !== rule.action ||
              existing.mode !== rule.mode
            ) {
              const qualifiedId = `legacy:${sourceId}:${rule.id}`;
              const qualifiedRows = yield* sql<{
                id: string;
                origin_pattern: string;
                action: string;
                mode: string;
              }>`
                SELECT id, origin_pattern, action, mode FROM keystone_policy_rules WHERE id = ${qualifiedId}
              `;
              const qualified = qualifiedRows[0];
              if (qualified === undefined) {
                yield* sql`
                  INSERT INTO keystone_policy_rules (id, origin_pattern, action, mode, reason, updated_at)
                  VALUES (${qualifiedId}, ${rule.originPattern}, ${rule.action}, ${rule.mode}, ${rule.reason}, ${rule.updatedAt})
                `;
                importedRuleCount += 1;
              } else if (rule.mode === "deny" && qualified.mode !== "deny") {
                yield* sql`
                  UPDATE keystone_policy_rules
                  SET origin_pattern = ${rule.originPattern},
                      action = ${rule.action},
                      mode = 'deny',
                      reason = ${rule.reason},
                      updated_at = ${rule.updatedAt}
                  WHERE id = ${qualifiedId}
                `;
                importedRuleCount += 1;
              }
            }
          }

          let killSwitchMerged = false;
          const legacyKs = input.killSwitch;
          if (
            legacyKs !== undefined &&
            legacyKs !== null &&
            (legacyKs.globalRevoked || legacyKs.revokedSessions.length > 0)
          ) {
            const ksRows = yield* sql<{ payload: string }>`
              SELECT payload FROM keystone_kill_switch WHERE key = 'state'
            `;
            const current =
              ksRows[0] !== undefined
                ? (decodeJsonString(ksRows[0].payload) as PolicyKillSwitchState)
                : defaultKillSwitch(timestamp);
            const mergedRevokedSessions = [
              ...new Set([...current.revokedSessions, ...legacyKs.revokedSessions]),
            ];
            const mergedGlobal = current.globalRevoked || legacyKs.globalRevoked;
            const merged: PolicyKillSwitchState = {
              globalRevoked: mergedGlobal,
              revokedSessions: mergedRevokedSessions,
              reason: current.reason ?? legacyKs.reason ?? "Migrated desktop kill-switch state.",
              updatedAt: timestamp,
            };
            yield* saveKillSwitch(merged);
            if (mergedGlobal) {
              yield* sql`DELETE FROM keystone_pending_approvals`;
              yield* sql`DELETE FROM keystone_approval_tokens`;
            } else {
              for (const sid of legacyKs.revokedSessions) {
                yield* sql`DELETE FROM keystone_pending_approvals WHERE session_id = ${sid}`;
                yield* sql`DELETE FROM keystone_approval_tokens WHERE session_id = ${sid}`;
              }
            }
            killSwitchMerged = true;
          }

          yield* sql`
            INSERT INTO area_meta (key, value) VALUES (${markerKey}, 'done')
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
          `;

          return {
            sourceId,
            completed: true,
            alreadyCompleted: false,
            importedRuleCount,
            killSwitchMerged,
          } satisfies LegacyDesktopCutoverResult;
        }),
      );
    },
    Effect.mapError(fail("importLegacyDesktopState")),
  );

  const insertReceiptTx = Effect.fn("KeystoneStore.insertReceiptTx")(function* (
    input: AppendReceiptInput,
    timestamp: IsoDateTime,
  ) {
    const id = `rcpt_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 20)}`;
    const argsRedacted = redactReceiptArgs(input.args ?? {});
    const safeOrigin = sanitizeOriginForReceipt(input.origin);
    const safeReason = redactString(input.reason);
    const errorText = input.error ? redactString(input.error) : null;
    const [headRows, cpRows] = yield* Effect.all([
      sql<{ sequence: number; hash: string }>`
        SELECT sequence, hash FROM keystone_action_receipts ORDER BY sequence DESC LIMIT 1
      `,
      sql<{ last_sequence: number; head_hash: string }>`
        SELECT last_sequence, head_hash FROM keystone_receipt_checkpoint WHERE id = 'head'
      `,
    ]);
    const head = headRows[0];
    const cp = cpRows[0];

    if (cp === undefined) {
      if (head !== undefined) {
        return yield* new KeystoneStoreError({
          operation: "appendReceipt",
          message: `Receipt chain tamper detected before append: checkpoint missing while head sequence ${head.sequence} exists.`,
        });
      }
    } else if (
      head === undefined ||
      head.sequence !== cp.last_sequence ||
      head.hash !== cp.head_hash
    ) {
      return yield* new KeystoneStoreError({
        operation: "appendReceipt",
        message: `Receipt chain tamper detected before append: checkpoint (${cp.last_sequence}, ${cp.head_hash}) disagrees with head (${head?.sequence ?? 0}, ${head?.hash ?? GENESIS_RECEIPT_HASH}).`,
      });
    }

    const prevHash = head?.hash ?? GENESIS_RECEIPT_HASH;
    const nextSequence = (head?.sequence ?? 0) + 1;
    const unsigned: Omit<ActionReceipt, "hash"> = {
      sequence: nextSequence,
      id,
      timestamp,
      sessionId: input.sessionId ?? null,
      agentId: input.agentId,
      origin: safeOrigin,
      action: input.action,
      toolName: input.toolName,
      decision: input.decision,
      reason: safeReason,
      argsRedacted,
      ok: input.ok,
      error: errorText,
      prevHash,
    };
    const hash = computeReceiptHash(unsigned);
    yield* sql`
      INSERT INTO keystone_action_receipts (
        sequence, id, timestamp, session_id, agent_id, origin, action, tool_name,
        decision, reason, args_redacted, ok, error, prev_hash, hash
      ) VALUES (
        ${nextSequence}, ${id}, ${timestamp}, ${unsigned.sessionId}, ${unsigned.agentId},
        ${unsigned.origin}, ${unsigned.action}, ${unsigned.toolName}, ${unsigned.decision},
        ${unsigned.reason}, ${encodeJsonString(argsRedacted)}, ${unsigned.ok ? 1 : 0},
        ${errorText}, ${prevHash}, ${hash}
      )
    `;
    yield* sql`
      INSERT INTO keystone_receipt_checkpoint (id, last_sequence, head_hash, updated_at)
      VALUES ('head', ${nextSequence}, ${hash}, ${timestamp})
      ON CONFLICT(id) DO UPDATE SET
        last_sequence = excluded.last_sequence,
        head_hash = excluded.head_hash,
        updated_at = excluded.updated_at
    `;
    return { ...unsigned, hash };
  });

  const appendReceipt: KeystoneStoreService["appendReceipt"] = Effect.fn(
    "KeystoneStore.appendReceipt",
  )(
    function* (input) {
      const timestamp = yield* nowIso();
      return yield* sql.withTransaction(insertReceiptTx(input, timestamp));
    },
    Effect.mapError(fail("appendReceipt")),
  );

  const evaluatePolicy: KeystoneStoreService["evaluatePolicy"] = Effect.fn(
    "KeystoneStore.evaluatePolicy",
  )(
    function* (input) {
      const timestamp = yield* nowIso();
      const nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe());
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const ksRows = yield* sql<{ payload: string }>`
            SELECT payload FROM keystone_kill_switch WHERE key = 'state'
          `;
          const killSwitch =
            ksRows[0] !== undefined
              ? (decodeJsonString(ksRows[0].payload) as PolicyKillSwitchState)
              : defaultKillSwitch(timestamp);
          const ruleRows = yield* sql<RuleRow>`
            SELECT id, origin_pattern, action, mode, reason, updated_at
            FROM keystone_policy_rules ORDER BY updated_at DESC
          `;
          const rules = ruleRows.map((row) => ({
            id: row.id,
            originPattern: row.origin_pattern,
            action: row.action,
            mode: row.mode as PolicyMode,
            reason: row.reason,
            updatedAt: row.updated_at,
          }));
          const policyRevision = computePolicyRevision({ killSwitch, rules });

          let matchedGrant: {
            readonly token: string;
            readonly origin: string;
            readonly action: PolicyActionKind;
            readonly operationHash: string;
            readonly sessionId: string | null;
          } | null = null;

          if (input.approvalToken !== undefined && input.approvalToken.trim().length > 0) {
            const parsedOrigin = parsePolicyTargetUrl(input.origin);
            if (parsedOrigin.ok) {
              const tokenRows = yield* sql<{
                token: string;
                origin: string;
                action: string;
                target: string;
                operation_hash: string;
                session_id: string | null;
                expires_at_ms: number;
              }>`
                SELECT token, origin, action, target, operation_hash, session_id, expires_at_ms
                FROM keystone_approval_tokens WHERE token = ${input.approvalToken}
              `;
              const grant = tokenRows[0];
              if (grant !== undefined) {
                if (nowMs > grant.expires_at_ms) {
                  yield* sql`DELETE FROM keystone_approval_tokens WHERE token = ${grant.token}`;
                } else {
                  const reqTarget = input.target ?? input.targetLabel ?? "";
                  const reqOpHash =
                    input.operationHash !== undefined
                      ? input.operationHash.trim()
                      : computeOperationHash({
                          origin: parsedOrigin.origin,
                          action: input.action,
                          target: reqTarget,
                        });
                  const storedOpHash = grant.operation_hash.trim();
                  const sessionMatches =
                    grant.session_id === null || grant.session_id === (input.sessionId ?? null);
                  if (
                    grant.origin === parsedOrigin.origin &&
                    grant.action === input.action &&
                    grant.target === reqTarget &&
                    storedOpHash.length > 0 &&
                    reqOpHash.length > 0 &&
                    storedOpHash === reqOpHash &&
                    sessionMatches
                  ) {
                    matchedGrant = {
                      token: grant.token,
                      origin: grant.origin,
                      action: grant.action as PolicyActionKind,
                      operationHash: storedOpHash,
                      sessionId: grant.session_id,
                    };
                  }
                }
              }
            }
          }

          let tokenConsumedByCore = false;
          const outcome = evaluatePolicyCore({
            killSwitch,
            rules,
            hardBlockedOrigins: DEFAULT_HARD_BLOCKED_ORIGINS,
            sensitiveKeywords: DEFAULT_SENSITIVE_CONTROL_KEYWORDS,
            ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
            origin: input.origin,
            action: input.action,
            ...(input.targetLabel !== undefined ? { targetLabel: input.targetLabel } : {}),
            tryConsumeToken: () => {
              if (matchedGrant === null) return false;
              tokenConsumedByCore = true;
              return true;
            },
          });

          let consumedGrant: ConsumedApprovalGrant | null = null;
          let finalDecision = outcome.decision;
          let finalReason = outcome.reason;

          if (tokenConsumedByCore && matchedGrant !== null && outcome.decision === "allow") {
            const deleted = yield* sql<{ token: string }>`
              DELETE FROM keystone_approval_tokens WHERE token = ${matchedGrant.token} RETURNING token
            `;
            if (deleted.length === 1) {
              consumedGrant = {
                grantId: deriveApprovalGrantId(matchedGrant.token),
                origin: matchedGrant.origin,
                action: matchedGrant.action,
                operationHash: matchedGrant.operationHash,
                sessionId: matchedGrant.sessionId,
              };
            } else {
              finalDecision = "approve";
              finalReason = "Approval token was already consumed.";
            }
          }

          const finalResult: PolicyEvaluationResult = {
            decision: finalDecision,
            reason: finalReason,
            matchedRuleId: outcome.matchedRuleId,
            hardBlocked: outcome.hardBlocked,
            killSwitchActive: outcome.killSwitchActive,
            consumedGrant,
            policyRevision,
          };

          const receipt = yield* insertReceiptTx(
            {
              sessionId: input.sessionId ?? null,
              agentId: input.agentId,
              origin: input.origin,
              action: input.action,
              toolName: input.toolName ?? input.action,
              decision: finalResult.decision,
              reason: finalResult.reason,
              args: {
                ...(input.target !== undefined ? { target: input.target } : {}),
                policyRevision,
                ...(consumedGrant !== null ? { consumedGrantId: consumedGrant.grantId } : {}),
              },
              ok: finalResult.decision === "allow",
              error: finalResult.decision === "allow" ? null : finalResult.reason,
            },
            timestamp,
          );

          return { result: finalResult, receipt };
        }),
      );
    },
    Effect.mapError(fail("evaluatePolicy")),
  );

  const enqueueApproval: KeystoneStoreService["enqueueApproval"] = Effect.fn(
    "KeystoneStore.enqueueApproval",
  )(
    function* (input) {
      const createdAt = yield* nowIso();
      const parsedOrigin = parsePolicyTargetUrl(input.origin);
      const canonicalOrigin = parsedOrigin.ok
        ? parsedOrigin.origin
        : sanitizeOriginForReceipt(input.origin);
      const target = input.target ?? input.targetLabel ?? "";
      let operationHash: string;
      if (input.operationHash !== undefined) {
        const trimmedOpHash =
          typeof input.operationHash === "string" ? input.operationHash.trim() : "";
        if (trimmedOpHash.length === 0) {
          return yield* new KeystoneStoreError({
            operation: "enqueueApproval",
            message: "operationHash must be a non-empty string when explicitly provided.",
          });
        }
        operationHash = trimmedOpHash;
      } else {
        operationHash = computeOperationHash({
          origin: canonicalOrigin,
          action: input.action,
          target,
        });
      }
      const prompt: PendingApprovalPrompt = {
        id: `appr_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16)}`,
        sessionId: input.sessionId ?? null,
        agentId: input.agentId,
        origin: canonicalOrigin,
        action: input.action,
        summary: redactString(input.summary),
        targetLabel: input.targetLabel ?? null,
        target,
        operationHash,
        ...(input.amountLabel !== undefined ? { amountLabel: input.amountLabel } : {}),
        createdAt,
      };
      yield* sql`
        INSERT INTO keystone_pending_approvals (
          id, session_id, agent_id, origin, action, summary, target_label, target, operation_hash, amount_label, created_at
        ) VALUES (
          ${prompt.id}, ${prompt.sessionId}, ${prompt.agentId}, ${prompt.origin}, ${prompt.action},
          ${prompt.summary}, ${prompt.targetLabel}, ${target}, ${operationHash},
          ${prompt.amountLabel ?? null}, ${createdAt}
        )
      `;
      return prompt;
    },
    Effect.mapError(fail("enqueueApproval")),
  );

  const listPendingApprovals: KeystoneStoreService["listPendingApprovals"] = Effect.fn(
    "KeystoneStore.listPendingApprovals",
  )(
    function* (limit = MAX_ROUTINE_STATUS_LIMIT) {
      const capped = Math.max(1, Math.min(Math.floor(limit), MAX_ROUTINE_STATUS_LIMIT));
      const rows = yield* sql<{
        id: string;
        session_id: string | null;
        agent_id: string;
        origin: string;
        action: string;
        summary: string;
        target_label: string | null;
        target: string | null;
        operation_hash: string | null;
        amount_label: string | null;
        created_at: string;
      }>`SELECT * FROM keystone_pending_approvals ORDER BY created_at ASC LIMIT ${capped}`;
      return rows.map((row): PendingApprovalPrompt => ({
        id: row.id,
        sessionId: row.session_id,
        agentId: row.agent_id,
        origin: row.origin,
        action: row.action as PolicyActionKind,
        summary: row.summary,
        targetLabel: row.target_label,
        ...(row.target !== null ? { target: row.target } : {}),
        ...(row.operation_hash !== null ? { operationHash: row.operation_hash } : {}),
        ...(row.amount_label !== null ? { amountLabel: row.amount_label } : {}),
        createdAt: row.created_at as IsoDateTime,
      }));
    },
    Effect.mapError(fail("listPendingApprovals")),
  );

  const resolveApproval: KeystoneStoreService["resolveApproval"] = Effect.fn(
    "KeystoneStore.resolveApproval",
  )(
    function* (id, approved) {
      const timestamp = yield* nowIso();
      const expiresAtMs = DateTime.toEpochMillis(DateTime.nowUnsafe()) + APPROVAL_TOKEN_TTL_MS;
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{
            id: string;
            session_id: string | null;
            agent_id: string;
            origin: string;
            action: string;
            summary: string;
            target_label: string | null;
            target: string | null;
            operation_hash: string | null;
          }>`SELECT * FROM keystone_pending_approvals WHERE id = ${id}`;
          const prompt = rows[0];
          if (prompt === undefined) {
            return { ok: false, approvalToken: null, receipt: null };
          }
          yield* sql`DELETE FROM keystone_pending_approvals WHERE id = ${id}`;

          const ksRows = yield* sql<{ payload: string }>`
            SELECT payload FROM keystone_kill_switch WHERE key = 'state'
          `;
          const ks =
            ksRows[0] !== undefined
              ? (decodeJsonString(ksRows[0].payload) as PolicyKillSwitchState)
              : defaultKillSwitch(timestamp);
          const sessionRevoked =
            prompt.session_id !== null && ks.revokedSessions.includes(prompt.session_id);
          if (ks.globalRevoked || sessionRevoked) {
            const receipt = yield* insertReceiptTx(
              {
                sessionId: prompt.session_id,
                agentId: prompt.agent_id,
                origin: prompt.origin,
                action: prompt.action as PolicyActionKind,
                toolName: "approval_decision",
                decision: "deny",
                reason: "Blocked because the kill-switch is active.",
                args: { approvalId: prompt.id },
                ok: false,
                error: "Kill-switch active.",
              },
              timestamp,
            );
            return { ok: false, approvalToken: null, receipt };
          }

          let approvalToken: string | null = null;
          if (approved) {
            const boundOpHash = prompt.operation_hash?.trim() ?? "";
            if (boundOpHash.length === 0) {
              const receipt = yield* insertReceiptTx(
                {
                  sessionId: prompt.session_id,
                  agentId: prompt.agent_id,
                  origin: prompt.origin,
                  action: prompt.action as PolicyActionKind,
                  toolName: "approval_decision",
                  decision: "deny",
                  reason: "Pending approval prompt is missing an operation_hash binding.",
                  args: { approvalId: prompt.id },
                  ok: false,
                  error: "Missing operation_hash binding.",
                },
                timestamp,
              );
              return { ok: false, approvalToken: null, receipt };
            }
            approvalToken = `aprt_${SecureRandom.uuidV4Unsafe().replaceAll("-", "")}`;
            yield* sql`
              INSERT INTO keystone_approval_tokens (
                token, origin, action, target, operation_hash, session_id, expires_at_ms
              ) VALUES (
                ${approvalToken}, ${prompt.origin}, ${prompt.action},
                ${prompt.target ?? prompt.target_label ?? ""},
                ${boundOpHash},
                ${prompt.session_id},
                ${expiresAtMs}
              )
            `;
          }

          const receipt = yield* insertReceiptTx(
            {
              sessionId: prompt.session_id,
              agentId: prompt.agent_id,
              origin: prompt.origin,
              action: prompt.action as PolicyActionKind,
              toolName: "approval_decision",
              decision: approved ? "allow" : "deny",
              reason: approved ? "Approved in Approval Pill." : "Denied in Approval Pill.",
              args: { approvalId: prompt.id },
              ok: approved,
              error: approved ? null : "Denied by user.",
            },
            timestamp,
          );

          return { ok: true, approvalToken, receipt };
        }),
      );
    },
    Effect.mapError(fail("resolveApproval")),
  );

  const listReceipts: KeystoneStoreService["listReceipts"] = Effect.fn(
    "KeystoneStore.listReceipts",
  )(
    function* (limit = 50) {
      const capped = Math.max(1, Math.min(limit, 500));
      const rows = yield* sql<ReceiptRow>`
        SELECT sequence, id, timestamp, session_id, agent_id, origin, action, tool_name,
               decision, reason, args_redacted, ok, error, prev_hash, hash
        FROM keystone_action_receipts ORDER BY sequence DESC LIMIT ${capped}
      `;
      return rows.map(rowToReceipt);
    },
    Effect.mapError(fail("listReceipts")),
  );

  const getReceiptIntegritySummary: KeystoneStoreService["getReceiptIntegritySummary"] = Effect.fn(
    "KeystoneStore.getReceiptIntegritySummary",
  )(
    function* () {
      const [headRows, cpRows] = yield* Effect.all([
        sql<{ sequence: number; hash: string }>`
          SELECT sequence, hash FROM keystone_action_receipts ORDER BY sequence DESC LIMIT 1
        `,
        sql<{ last_sequence: number; head_hash: string }>`
          SELECT last_sequence, head_hash FROM keystone_receipt_checkpoint WHERE id = 'head'
        `,
      ]);
      const head = headRows[0];
      const cp = cpRows[0];

      if (cp === undefined) {
        if (head === undefined) {
          return { valid: true, count: 0, brokenAtSequence: null, headHash: GENESIS_RECEIPT_HASH };
        }
        return {
          valid: false,
          count: head.sequence,
          brokenAtSequence: head.sequence,
          headHash: GENESIS_RECEIPT_HASH,
        };
      }

      if (head === undefined || head.sequence !== cp.last_sequence || head.hash !== cp.head_hash) {
        return {
          valid: false,
          count: cp.last_sequence,
          brokenAtSequence: head === undefined ? 1 : head.sequence + 1,
          headHash: cp.head_hash,
        };
      }

      return {
        valid: true,
        count: cp.last_sequence,
        brokenAtSequence: null,
        headHash: cp.head_hash,
      };
    },
    Effect.mapError(fail("getReceiptIntegritySummary")),
  );

  const verifyReceiptChain: KeystoneStoreService["verifyReceiptChain"] = Effect.fn(
    "KeystoneStore.verifyReceiptChain",
  )(
    function* () {
      const rows = yield* sql<ReceiptRow>`
        SELECT sequence, id, timestamp, session_id, agent_id, origin, action, tool_name,
               decision, reason, args_redacted, ok, error, prev_hash, hash
        FROM keystone_action_receipts ORDER BY sequence ASC
      `;
      const cpRows = yield* sql<{ last_sequence: number; head_hash: string }>`
        SELECT last_sequence, head_hash FROM keystone_receipt_checkpoint WHERE id = 'head'
      `;
      const cp = cpRows[0];
      let expectedPrev: string = GENESIS_RECEIPT_HASH;
      let expectedSeq = 1;
      for (const row of rows) {
        const receipt = rowToReceipt(row);
        if (receipt.sequence !== expectedSeq || receipt.prevHash !== expectedPrev) {
          return {
            valid: false,
            count: rows.length,
            brokenAtSequence: receipt.sequence,
            headHash: expectedPrev,
          };
        }
        const { hash, ...unsigned } = receipt;
        const recomputed = computeReceiptHash(unsigned);
        if (recomputed !== hash) {
          return {
            valid: false,
            count: rows.length,
            brokenAtSequence: receipt.sequence,
            headHash: expectedPrev,
          };
        }
        expectedPrev = hash;
        expectedSeq += 1;
      }
      if (cp === undefined) {
        if (rows.length > 0) {
          return {
            valid: false,
            count: rows.length,
            brokenAtSequence: rows[0]!.sequence,
            headHash: GENESIS_RECEIPT_HASH,
          };
        }
      } else if (
        rows.length !== cp.last_sequence ||
        (rows.at(-1)?.sequence ?? 0) !== cp.last_sequence ||
        expectedPrev !== cp.head_hash
      ) {
        return {
          valid: false,
          count: rows.length,
          brokenAtSequence: (rows.at(-1)?.sequence ?? 0) + 1,
          headHash: cp.head_hash,
        };
      }
      return {
        valid: true,
        count: rows.length,
        brokenAtSequence: null,
        headHash: expectedPrev,
      };
    },
    Effect.mapError(fail("verifyReceiptChain")),
  );

  const saveTaughtTool: KeystoneStoreService["saveTaughtTool"] = Effect.fn(
    "KeystoneStore.saveTaughtTool",
  )(
    function* (origin, script) {
      const updatedAt = yield* nowIso();
      yield* sql`
        INSERT INTO keystone_taught_tools (name, origin, payload, updated_at)
        VALUES (${script.name}, ${origin}, ${encodeJsonString(script)}, ${updatedAt})
        ON CONFLICT(name) DO UPDATE SET
          origin = excluded.origin,
          payload = excluded.payload,
          updated_at = excluded.updated_at
      `;
    },
    Effect.mapError(fail("saveTaughtTool")),
  );

  const listTaughtTools: KeystoneStoreService["listTaughtTools"] = Effect.fn(
    "KeystoneStore.listTaughtTools",
  )(
    function* () {
      const rows = yield* sql<{ payload: string }>`
        SELECT payload FROM keystone_taught_tools ORDER BY updated_at DESC
      `;
      return rows.map((row) => decodeJsonString(row.payload) as TeachKeystoneScript);
    },
    Effect.mapError(fail("listTaughtTools")),
  );

  return {
    listRules,
    upsertRule,
    deleteRule,
    getKillSwitch,
    getPersistedKillSwitch,
    triggerKillSwitch,
    resetKillSwitch,
    importLegacyDesktopState,
    evaluatePolicy,
    enqueueApproval,
    listPendingApprovals,
    resolveApproval,
    appendReceipt,
    listReceipts,
    getReceiptIntegritySummary,
    verifyReceiptChain,
    saveTaughtTool,
    listTaughtTools,
  };
};

export const layer = Layer.effect(
  KeystoneStore,
  Effect.gen(function* () {
    const sql = yield* openAreaSql(
      yield* areaDatabasePath("keystone"),
      KEYSTONE_STORE_MIGRATIONS,
      "keystone",
    );
    return KeystoneStore.of(makeKeystoneStore(sql));
  }).pipe(Effect.mapError(fail("open"))),
).pipe(Layer.provide(NodeServices.layer));
