import {
  computeReceiptHash,
  parsePolicyTargetUrl,
  projectSafeReceiptArgs,
  redactString as sharedRedactString,
  sanitizeUrlStrict,
} from "@t3tools/shared/keystonePolicy";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";

import type {
  ActionReceipt,
  IsoDateTime,
  PolicyActionKind,
  PolicyMode,
  ReceiptChainVerification,
} from "@t3tools/contracts";

import type { SlpBrowserConnection } from "../browser/store/BrowserStore.ts";

export const GENESIS_RECEIPT_HASH = "GENESIS";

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

const redactReceiptArgs = (args: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  projectSafeReceiptArgs(args);

export interface RecordActionReceiptInput {
  readonly sessionId?: string | null;
  readonly agentId: string;
  readonly origin: string;
  readonly action: PolicyActionKind;
  readonly toolName: string;
  readonly decision: PolicyMode;
  readonly reason: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly ok: boolean;
  readonly error?: string | null;
  readonly timestamp?: string;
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

const RECEIPT_SCHEMA = `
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
CREATE TABLE IF NOT EXISTS keystone_receipt_checkpoint (
  id TEXT PRIMARY KEY CHECK (id = 'head'),
  last_sequence INTEGER NOT NULL,
  head_hash TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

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

/**
 * Append-only, hash-chained, tamper-evident Action Receipts sharing one lean SQLite connection
 * (`SlpBrowserDatabase` in production, `:memory:` in tests) with zero extra worker threads.
 */
export class ActionReceiptStore {
  private readonly db: SlpBrowserConnection;

  constructor(db: SlpBrowserConnection) {
    this.db = db;
    this.db.exec(RECEIPT_SCHEMA);
  }

  append(input: RecordActionReceiptInput): ActionReceipt {
    this.db.exec("SAVEPOINT keystone_receipt_append");
    try {
      const head = this.db
        .prepare(
          "SELECT sequence, hash FROM keystone_action_receipts ORDER BY sequence DESC LIMIT 1",
        )
        .get() as { sequence: number; hash: string } | undefined;
      const checkpoint = this.readCheckpoint();

      if (checkpoint === null) {
        if (head !== undefined) {
          throw new Error(
            `Receipt chain tamper detected before append: checkpoint missing while head sequence ${head.sequence} exists.`,
          );
        }
      } else if (
        head === undefined ||
        head.sequence !== checkpoint.last_sequence ||
        head.hash !== checkpoint.head_hash
      ) {
        throw new Error(
          `Receipt chain tamper detected before append: checkpoint (${checkpoint.last_sequence}, ${checkpoint.head_hash}) disagrees with head (${head?.sequence ?? 0}, ${head?.hash ?? GENESIS_RECEIPT_HASH}).`,
        );
      }

      const nextSequence = (head?.sequence ?? 0) + 1;
      const prevHash = head?.hash ?? GENESIS_RECEIPT_HASH;
      const id = `rcpt_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 20)}`;
      const timestamp = (input.timestamp ??
        DateTime.formatIso(DateTime.nowUnsafe())) as IsoDateTime;
      const argsRedacted = redactReceiptArgs(input.args ?? {});
      const safeOrigin = sanitizeOriginForReceipt(input.origin);
      const safeReason = redactString(input.reason);
      const error = input.error ? redactString(input.error) : null;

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
        error,
        prevHash,
      };
      const hash = computeReceiptHash(unsigned);

      this.db
        .prepare(
          `INSERT INTO keystone_action_receipts (
            sequence, id, timestamp, session_id, agent_id, origin, action, tool_name,
            decision, reason, args_redacted, ok, error, prev_hash, hash
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          nextSequence,
          id,
          timestamp,
          unsigned.sessionId,
          unsigned.agentId,
          unsigned.origin,
          unsigned.action,
          unsigned.toolName,
          unsigned.decision,
          unsigned.reason,
          JSON.stringify(argsRedacted),
          unsigned.ok ? 1 : 0,
          error,
          prevHash,
          hash,
        );

      this.db
        .prepare(
          `INSERT INTO keystone_receipt_checkpoint (id, last_sequence, head_hash, updated_at)
           VALUES ('head', ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             last_sequence = excluded.last_sequence,
             head_hash = excluded.head_hash,
             updated_at = excluded.updated_at`,
        )
        .run(nextSequence, hash, timestamp);

      this.db.exec("RELEASE SAVEPOINT keystone_receipt_append");
      return { ...unsigned, hash };
    } catch (error) {
      try {
        this.db.exec("ROLLBACK TO SAVEPOINT keystone_receipt_append");
        this.db.exec("RELEASE SAVEPOINT keystone_receipt_append");
      } catch {
        // Ignore rollback cleanup failure if connection closed.
      }
      throw error;
    }
  }

  list(limit = 50): ReadonlyArray<ActionReceipt> {
    const capped = Math.max(1, Math.min(limit, 500));
    const rows = this.db
      .prepare(
        `SELECT sequence, id, timestamp, session_id, agent_id, origin, action, tool_name,
                decision, reason, args_redacted, ok, error, prev_hash, hash
         FROM keystone_action_receipts ORDER BY sequence DESC LIMIT ?`,
      )
      .all(capped) as unknown as ReadonlyArray<ReceiptRow>;
    return rows.map(rowToReceipt);
  }

  count(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM keystone_action_receipts").get() as
      | { count: number }
      | undefined;
    return row?.count ?? 0;
  }

  private readCheckpoint(): { readonly last_sequence: number; readonly head_hash: string } | null {
    const row = this.db
      .prepare("SELECT last_sequence, head_hash FROM keystone_receipt_checkpoint WHERE id = 'head'")
      .get() as { last_sequence: number; head_hash: string } | undefined;
    return row ?? null;
  }

  /** O(1) bounded integrity summary checking sequence and head hash against durable checkpoint without table scans. */
  getIntegritySummary(): ReceiptChainVerification {
    const head = this.db
      .prepare("SELECT sequence, hash FROM keystone_action_receipts ORDER BY sequence DESC LIMIT 1")
      .get() as { sequence: number; hash: string } | undefined;
    const checkpoint = this.readCheckpoint();

    if (checkpoint === null) {
      if (head === undefined) {
        return {
          valid: true,
          count: 0,
          brokenAtSequence: null,
          headHash: GENESIS_RECEIPT_HASH,
        };
      }
      return {
        valid: false,
        count: head.sequence,
        brokenAtSequence: head.sequence,
        headHash: GENESIS_RECEIPT_HASH,
      };
    }

    if (
      head === undefined ||
      head.sequence !== checkpoint.last_sequence ||
      head.hash !== checkpoint.head_hash
    ) {
      return {
        valid: false,
        count: checkpoint.last_sequence,
        brokenAtSequence: head === undefined ? 1 : head.sequence + 1,
        headHash: checkpoint.head_hash,
      };
    }

    return {
      valid: true,
      count: checkpoint.last_sequence,
      brokenAtSequence: null,
      headHash: checkpoint.head_hash,
    };
  }

  verifyChain(): ReceiptChainVerification {
    const rows = this.db
      .prepare(
        `SELECT sequence, id, timestamp, session_id, agent_id, origin, action, tool_name,
                decision, reason, args_redacted, ok, error, prev_hash, hash
         FROM keystone_action_receipts ORDER BY sequence ASC`,
      )
      .all() as unknown as ReadonlyArray<ReceiptRow>;

    const checkpoint = this.readCheckpoint();
    let expectedPrev: string = GENESIS_RECEIPT_HASH;
    let expectedSequence = 1;
    for (const row of rows) {
      const receipt = rowToReceipt(row);
      if (receipt.sequence !== expectedSequence || receipt.prevHash !== expectedPrev) {
        return {
          valid: false,
          count: rows.length,
          brokenAtSequence: receipt.sequence,
          headHash: expectedPrev,
        };
      }
      const { hash, ...unsigned } = receipt;
      if (computeReceiptHash(unsigned) !== hash) {
        return {
          valid: false,
          count: rows.length,
          brokenAtSequence: receipt.sequence,
          headHash: expectedPrev,
        };
      }
      expectedPrev = hash;
      expectedSequence += 1;
    }

    if (checkpoint === null) {
      if (rows.length > 0) {
        return {
          valid: false,
          count: rows.length,
          brokenAtSequence: rows[0]!.sequence,
          headHash: GENESIS_RECEIPT_HASH,
        };
      }
    } else if (
      rows.length !== checkpoint.last_sequence ||
      (rows.at(-1)?.sequence ?? 0) !== checkpoint.last_sequence ||
      expectedPrev !== checkpoint.head_hash
    ) {
      return {
        valid: false,
        count: rows.length,
        brokenAtSequence: (rows.at(-1)?.sequence ?? 0) + 1,
        headHash: checkpoint.head_hash,
      };
    }

    return {
      valid: true,
      count: rows.length,
      brokenAtSequence: null,
      headHash: expectedPrev,
    };
  }
}
