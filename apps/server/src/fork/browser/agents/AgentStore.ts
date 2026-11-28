import {
  AgentAuditEntry,
  AgentGrant,
  BROWSER_AUDIT_MAX_ROWS,
  type ListAuditInput,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../config.ts";
import { OUTCOME_UNKNOWN_REASON } from "./auditFields.ts";
import type { AuditDraft } from "./auditDraft.ts";
import type { FallbackLine } from "./AuditFallback.ts";

export type { AuditDraft } from "./auditDraft.ts";

export interface AppendedAudit {
  readonly entry: AgentAuditEntry;
  readonly aggregated: boolean;
  /** The key was already written in a final state, so nothing changed. */
  readonly duplicate: boolean;
}

/** An OAuth session tied to the approved agent identity (a grant's `clientId`) it signed in as. */
export interface SessionBinding {
  readonly sessionId: string;
  readonly clientId: string;
  readonly boundAt: string;
}

const SESSION_BINDING_RETAINED_MS = 60 * 24 * 60 * 60 * 1000;
const FALLBACK_KEYS_RETAINED_MS = 30 * 24 * 60 * 60 * 1000;
const CLEAN_SHUTDOWN_KEY = "clean_shutdown";
const QUARANTINE_ACK_KEY = "quarantine_acknowledged";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Retention runs per bucket, so rows one kind of caller can generate cheaply never evict
 * another kind. Action rows from the last day are never pruned; past the ceiling new agent
 * actions are refused instead.
 */
const AUDIT_RETENTION = {
  actionRows: 5_000,
  actionProtectedMs: DAY_MS,
  actionCeiling: 100_000,
  readRows: 2_000,
  refusalRows: 500,
} as const;

export type AuditBucket = "action" | "read" | "refusal";

/** Refusals and agent requests (lend prompts, handoffs) are client-generated, so they aggregate. */
export const auditBucket = (draft: AuditDraft): AuditBucket => {
  if (
    draft.result === "denied" ||
    draft.operation === "lend-request" ||
    draft.operation === "handoff"
  )
    return "refusal";
  if (draft.operation === "tool-call" && draft.actionClass === "read") return "read";
  return "action";
};

const aggregateKey = (draft: AuditDraft) =>
  JSON.stringify([
    draft.operation,
    draft.result,
    draft.toolName,
    draft.reason,
    draft.clientId,
    draft.threadId,
    draft.environmentId,
    draft.principalLabel,
  ]);

export class AgentStoreError extends Schema.TaggedError<AgentStoreError>()("AgentStoreError", {
  cause: Schema.Defect(),
}) {}

/** The last day already holds `retention.actionCeiling` agent actions. */
export class AuditCapacityError extends Schema.TaggedError<AuditCapacityError>()(
  "AuditCapacityError",
  {},
) {}

export class AgentStore extends Context.Service<
  AgentStore,
  {
    readonly loadGrants: Effect.Effect<ReadonlyArray<AgentGrant>, AgentStoreError>;
    /** A save with a lower revision than the stored one is ignored, so a late merge cannot undo a newer state. */
    readonly saveGrant: (
      grant: AgentGrant,
      revision: number,
    ) => Effect.Effect<void, AgentStoreError>;
    /** Upserts by `draft.key`: a `pending` intent is completed in place; a final row is never rewritten. */
    readonly writeAudit: (
      draft: AuditDraft,
    ) => Effect.Effect<AppendedAudit, AgentStoreError | AuditCapacityError>;
    /**
     * Applies fallback lines in one transaction, each line at most once. Keys claimed here stay
     * until `pruneMergedKeys`, which runs only once no batch can be replayed any more.
     */
    readonly merge: (
      lines: ReadonlyArray<FallbackLine>,
    ) => Effect.Effect<ReadonlyArray<AppendedAudit>, AgentStoreError>;
    /** Forgets merge keys older than the retention. Call only when no fallback batch or stranded line remains. */
    readonly pruneMergedKeys: Effect.Effect<void, AgentStoreError>;
    /** The highest grant revision stored; new revisions count up from it, never from a clock. */
    readonly maxGrantRevision: Effect.Effect<number, AgentStoreError>;
    /**
     * Starts a run: answers whether the previous run recorded an orderly exit, and clears that
     * record in the same transaction. A store with no record counts as an unclean exit.
     */
    readonly beginRun: Effect.Effect<{ readonly previousExitClean: boolean }, AgentStoreError>;
    /** The record of an orderly exit; absent after a crash, a kill or a power loss. */
    readonly markCleanShutdown: Effect.Effect<void, AgentStoreError>;
    /** Records that this run is not an orderly exit, before anything that would hide evidence of a loss. */
    readonly clearCleanMarker: Effect.Effect<void, AgentStoreError>;
    /** The quarantined fallback files whose loss risk Will's startup pause already covered. */
    readonly acknowledgedQuarantine: Effect.Effect<ReadonlyArray<string>, AgentStoreError>;
    readonly acknowledgeQuarantine: (
      names: ReadonlyArray<string>,
    ) => Effect.Effect<void, AgentStoreError>;
    /** Marks every intent still `pending` as `unknown`; run at startup, before any new intent. */
    readonly reconcilePending: Effect.Effect<number, AgentStoreError>;
    readonly listAudit: (input: ListAuditInput) => Effect.Effect<ReadonlyArray<AgentAuditEntry>>;
    readonly clearAudit: Effect.Effect<void, AgentStoreError>;
    readonly loadSessionBindings: Effect.Effect<ReadonlyArray<SessionBinding>>;
    readonly bindSession: (binding: SessionBinding) => Effect.Effect<void>;
  }
>()("t3/fork/browser/agents/AgentStore") {}

const isRetained = (binding: SessionBinding, now: number) =>
  now - Date.parse(binding.boundAt) < SESSION_BINDING_RETAINED_MS;

const decodeGrant = Schema.decodeUnknownOption(Schema.fromJsonString(AgentGrant));
const encodeGrant = Schema.encodeSync(Schema.fromJsonString(AgentGrant));
const decodeNameList = Schema.decodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeNameList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeAudit = Schema.decodeUnknownOption(AgentAuditEntry);

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const isCapacityError = Schema.is(AuditCapacityError);

const SCHEMA_STATEMENTS = [
  "CREATE TABLE IF NOT EXISTS grants (client_id TEXT PRIMARY KEY, grant_json TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0)",
  `CREATE TABLE IF NOT EXISTS session_bindings (
    session_id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    bound_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    operation TEXT NOT NULL,
    tool_name TEXT,
    result TEXT NOT NULL,
    reason TEXT,
    principal_label TEXT NOT NULL,
    environment_id TEXT,
    thread_id TEXT,
    client_id TEXT,
    item_id TEXT,
    origin TEXT,
    first_at TEXT,
    occurrences INTEGER NOT NULL DEFAULT 1
  )`,
  "CREATE TABLE IF NOT EXISTS fallback_merged (key TEXT PRIMARY KEY, merged_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS run_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
];

const AUDIT_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["first_at", "TEXT"],
  ["occurrences", "INTEGER NOT NULL DEFAULT 1"],
  ["entry_key", "TEXT"],
  ["bucket", "TEXT"],
  ["aggregate_key", "TEXT"],
  ["tab_id", "TEXT"],
  ["action_class", "TEXT"],
];

const INDEX_STATEMENTS = [
  "CREATE UNIQUE INDEX IF NOT EXISTS audit_entry_key ON audit(entry_key)",
  "CREATE INDEX IF NOT EXISTS audit_bucket_at ON audit(bucket, at)",
  "CREATE INDEX IF NOT EXISTS audit_aggregate ON audit(aggregate_key)",
  "CREATE INDEX IF NOT EXISTS audit_pending ON audit(result) WHERE result = 'pending'",
];

interface AuditRow {
  readonly id: number;
  readonly at: string;
  readonly operation: string;
  readonly tool_name: string | null;
  readonly result: string;
  readonly reason: string | null;
  readonly principal_label: string;
  readonly environment_id: string | null;
  readonly thread_id: string | null;
  readonly client_id: string | null;
  readonly item_id: string | null;
  readonly origin: string | null;
  readonly first_at: string | null;
  readonly occurrences: number;
  readonly bucket: string | null;
  readonly tab_id: string | null;
  readonly action_class: string | null;
}

const auditFromRow = (row: AuditRow) =>
  decodeAudit({
    id: row.id,
    at: row.at,
    operation: row.operation,
    toolName: row.tool_name,
    result: row.result,
    reason: row.reason,
    principalLabel: row.principal_label,
    environmentId: row.environment_id,
    threadId: row.thread_id,
    clientId: row.client_id,
    itemId: row.item_id,
    origin: row.origin,
    ...(row.bucket === "refusal"
      ? { count: row.occurrences, firstAt: row.first_at ?? row.at }
      : {}),
    ...(row.tab_id === null ? {} : { tabId: row.tab_id }),
    ...(row.action_class === null ? {} : { actionClass: row.action_class }),
  });

const toEntry = (row: AuditRow) => {
  const decoded = auditFromRow(row);
  if (decoded._tag === "None") throw new Error("The audit row failed schema validation");
  return decoded.value;
};

const setup = Effect.fn("AgentStore.setup")(function* (sql: SqlClient.SqlClient) {
  yield* sql.unsafe("PRAGMA journal_mode = WAL");
  yield* sql.unsafe("PRAGMA synchronous = FULL");
  for (const statement of SCHEMA_STATEMENTS) yield* sql.unsafe(statement);
  const grantColumns = new Set(
    (yield* sql.unsafe<{ name: string }>("PRAGMA table_info(grants)")).map((column) => column.name),
  );
  if (!grantColumns.has("revision"))
    yield* sql.unsafe("ALTER TABLE grants ADD COLUMN revision INTEGER NOT NULL DEFAULT 0");
  const auditColumns = new Set(
    (yield* sql.unsafe<{ name: string }>("PRAGMA table_info(audit)")).map((column) => column.name),
  );
  for (const [name, type] of AUDIT_COLUMNS)
    if (!auditColumns.has(name)) yield* sql.unsafe(`ALTER TABLE audit ADD COLUMN ${name} ${type}`);
  yield* sql.unsafe("UPDATE audit SET entry_key = 'legacy-' || id WHERE entry_key IS NULL");
  yield* sql.unsafe(
    auditColumns.has("is_refusal")
      ? "UPDATE audit SET bucket = CASE WHEN is_refusal = 1 OR result = 'denied' THEN 'refusal' ELSE 'action' END WHERE bucket IS NULL"
      : "UPDATE audit SET bucket = CASE WHEN result = 'denied' THEN 'refusal' ELSE 'action' END WHERE bucket IS NULL",
  );
  for (const statement of INDEX_STATEMENTS) yield* sql.unsafe(statement);
});

export type AuditRetention = { readonly [Key in keyof typeof AUDIT_RETENTION]: number };

const makeWithSql = (sql: SqlClient.SqlClient, retention: AuditRetention) => {
  const failed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchIf(
        (cause): cause is Exclude<E, AuditCapacityError> => !isCapacityError(cause),
        (cause) => Effect.fail(new AgentStoreError({ cause })),
      ),
    );
  const logged = <A, E, R>(label: string, effect: Effect.Effect<A, E, R>, fallback: A) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(`Wheelhouse agent store could not ${label}`, { cause }).pipe(
          Effect.as(fallback),
        ),
      ),
    );

  const prune = (bucket: AuditBucket, now: number) => {
    if (bucket === "action")
      return sql.unsafe(
        "DELETE FROM audit WHERE bucket = 'action' AND result NOT IN ('pending', 'unknown') AND at < ? AND id <= (SELECT id FROM audit WHERE bucket = 'action' ORDER BY id DESC LIMIT 1 OFFSET ?)",
        [iso(now - retention.actionProtectedMs), retention.actionRows],
      );
    return sql.unsafe(
      `DELETE FROM audit WHERE bucket = ? AND result NOT IN ('pending', 'unknown') AND id <= (SELECT id FROM audit WHERE bucket = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`,
      [bucket, bucket, bucket === "read" ? retention.readRows : retention.refusalRows],
    );
  };

  const draftParams = (draft: AuditDraft, bucket: AuditBucket, occurrences: number) => [
    draft.key,
    bucket,
    bucket === "refusal" ? aggregateKey(draft) : null,
    draft.at,
    draft.operation,
    draft.toolName,
    draft.result,
    draft.reason,
    draft.principalLabel,
    draft.environmentId,
    draft.threadId,
    draft.clientId,
    draft.itemId,
    draft.origin,
    draft.tabId ?? null,
    draft.actionClass ?? null,
    bucket === "refusal" ? draft.at : null,
    occurrences,
  ];

  const INSERT_COLUMNS =
    "entry_key, bucket, aggregate_key, at, operation, tool_name, result, reason, principal_label, environment_id, thread_id, client_id, item_id, origin, tab_id, action_class, first_at, occurrences";
  const INSERT_VALUES = "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?";

  const writeAggregated = Effect.fn("AgentStore.writeAggregated")(function* (
    draft: AuditDraft,
    occurrences: number,
  ) {
    const [previous] = yield* sql.unsafe<{ id: number }>(
      "SELECT id FROM audit WHERE bucket = 'refusal' AND aggregate_key = ? LIMIT 1",
      [aggregateKey(draft)],
    );
    if (previous !== undefined) {
      const [row] = yield* sql.unsafe<AuditRow>(
        "UPDATE audit SET at = ?, occurrences = occurrences + ?, item_id = ?, origin = ?, tab_id = ? WHERE id = ? RETURNING *",
        [draft.at, occurrences, draft.itemId, draft.origin, draft.tabId ?? null, previous.id],
      );
      return { entry: toEntry(row!), aggregated: true, duplicate: false } satisfies AppendedAudit;
    }
    const [row] = yield* sql.unsafe<AuditRow>(
      `INSERT INTO audit (${INSERT_COLUMNS}) VALUES (${INSERT_VALUES}) ON CONFLICT(entry_key) DO NOTHING RETURNING *`,
      draftParams(draft, "refusal", occurrences),
    );
    if (row === undefined) {
      const [existing] = yield* sql.unsafe<AuditRow>("SELECT * FROM audit WHERE entry_key = ?", [
        draft.key,
      ]);
      return {
        entry: toEntry(existing!),
        aggregated: true,
        duplicate: true,
      } satisfies AppendedAudit;
    }
    return { entry: toEntry(row), aggregated: false, duplicate: false } satisfies AppendedAudit;
  });

  const writeKeyed = Effect.fn("AgentStore.writeKeyed")(function* (
    draft: AuditDraft,
    bucket: AuditBucket,
    now: number,
  ) {
    if (bucket === "action" && draft.result === "pending") {
      const [counted] = yield* sql.unsafe<{ total: number }>(
        "SELECT COUNT(*) AS total FROM audit WHERE bucket = 'action' AND at >= ?",
        [iso(now - retention.actionProtectedMs)],
      );
      if ((counted?.total ?? 0) >= retention.actionCeiling) return yield* new AuditCapacityError();
    }
    const [row] = yield* sql.unsafe<AuditRow>(
      `INSERT INTO audit (${INSERT_COLUMNS}) VALUES (${INSERT_VALUES})
         ON CONFLICT(entry_key) DO UPDATE SET
           at = excluded.at,
           result = excluded.result,
           reason = excluded.reason,
           item_id = COALESCE(excluded.item_id, audit.item_id),
           origin = COALESCE(excluded.origin, audit.origin)
         WHERE audit.result = 'pending' AND excluded.result <> 'pending'
         RETURNING *`,
      draftParams(draft, bucket, 1),
    );
    if (row === undefined) {
      const [existing] = yield* sql.unsafe<AuditRow>("SELECT * FROM audit WHERE entry_key = ?", [
        draft.key,
      ]);
      return {
        entry: toEntry(existing!),
        aggregated: false,
        duplicate: true,
      } satisfies AppendedAudit;
    }
    return { entry: toEntry(row), aggregated: false, duplicate: false } satisfies AppendedAudit;
  });

  const writeRaw = Effect.fn("AgentStore.writeRaw")(function* (
    draft: AuditDraft,
    occurrences: number,
    now: number,
  ) {
    const bucket = auditBucket(draft);
    const appended =
      bucket === "refusal"
        ? yield* writeAggregated(draft, occurrences)
        : yield* writeKeyed(draft, bucket, now);
    if (!appended.duplicate && !appended.aggregated) yield* prune(bucket, now);
    return appended;
  });

  const saveGrantRaw = (grant: AgentGrant, revision: number) =>
    sql.unsafe(
      "INSERT INTO grants (client_id, grant_json, revision) VALUES (?, ?, ?) ON CONFLICT(client_id) DO UPDATE SET grant_json = excluded.grant_json, revision = excluded.revision WHERE excluded.revision >= grants.revision",
      [grant.clientId, encodeGrant(grant), revision],
    );

  return AgentStore.of({
    loadGrants: failed(
      sql.unsafe<{ grant_json: string }>("SELECT grant_json FROM grants").pipe(
        Effect.map((rows) =>
          rows.flatMap((row) => {
            const grant = decodeGrant(row.grant_json);
            return grant._tag === "Some" ? [grant.value] : [];
          }),
        ),
      ),
    ),
    saveGrant: Effect.fn("AgentStore.saveGrant")((grant, revision) =>
      failed(saveGrantRaw(grant, revision).pipe(Effect.asVoid)),
    ),
    writeAudit: Effect.fn("AgentStore.writeAudit")(function* (draft) {
      const now = yield* Clock.currentTimeMillis;
      return yield* failed(sql.withTransaction(Effect.suspend(() => writeRaw(draft, 1, now))));
    }),
    merge: Effect.fn("AgentStore.merge")(function* (lines) {
      const now = yield* Clock.currentTimeMillis;
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const appended: AppendedAudit[] = [];
            for (const line of lines) {
              if (line._tag === "Grant") {
                yield* saveGrantRaw(line.grant, line.revision);
                continue;
              }
              if (line._tag === "Refusals" || auditBucket(line.draft) === "refusal") {
                const claimed = yield* sql.unsafe<{ key: string }>(
                  "INSERT INTO fallback_merged (key, merged_at) VALUES (?, ?) ON CONFLICT(key) DO NOTHING RETURNING key",
                  [line.key, iso(now)],
                );
                if (claimed.length === 0) continue;
              }
              appended.push(
                yield* writeRaw(line.draft, line._tag === "Refusals" ? line.count : 1, now),
              );
            }
            return appended;
          }),
        )
        .pipe(Effect.mapError((cause) => new AgentStoreError({ cause })));
    }),
    pruneMergedKeys: Effect.flatMap(Clock.currentTimeMillis, (now) =>
      failed(
        sql
          .unsafe("DELETE FROM fallback_merged WHERE merged_at < ?", [
            iso(now - FALLBACK_KEYS_RETAINED_MS),
          ])
          .pipe(Effect.asVoid),
      ),
    ),
    maxGrantRevision: failed(
      sql
        .unsafe<{ top: number | null }>("SELECT MAX(revision) AS top FROM grants")
        .pipe(Effect.map(([row]) => row?.top ?? 0)),
    ),
    beginRun: failed(
      sql.withTransaction(
        Effect.gen(function* () {
          const [row] = yield* sql.unsafe<{ value: string }>(
            "SELECT value FROM run_state WHERE key = ?",
            [CLEAN_SHUTDOWN_KEY],
          );
          yield* sql.unsafe(
            "INSERT INTO run_state (key, value) VALUES (?, '0') ON CONFLICT(key) DO UPDATE SET value = '0'",
            [CLEAN_SHUTDOWN_KEY],
          );
          return { previousExitClean: row?.value === "1" };
        }),
      ),
    ),
    markCleanShutdown: failed(
      sql
        .unsafe(
          "INSERT INTO run_state (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
          [CLEAN_SHUTDOWN_KEY],
        )
        .pipe(Effect.asVoid),
    ),
    clearCleanMarker: failed(
      sql
        .unsafe(
          "INSERT INTO run_state (key, value) VALUES (?, '0') ON CONFLICT(key) DO UPDATE SET value = '0'",
          [CLEAN_SHUTDOWN_KEY],
        )
        .pipe(Effect.asVoid),
    ),
    acknowledgedQuarantine: failed(
      sql
        .unsafe<{ value: string }>("SELECT value FROM run_state WHERE key = ?", [
          QUARANTINE_ACK_KEY,
        ])
        .pipe(Effect.map(([row]) => (row === undefined ? [] : decodeNameList(row.value)))),
    ),
    acknowledgeQuarantine: Effect.fn("AgentStore.acknowledgeQuarantine")((names) =>
      failed(
        sql
          .unsafe(
            "INSERT INTO run_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [QUARANTINE_ACK_KEY, encodeNameList(names)],
          )
          .pipe(Effect.asVoid),
      ),
    ),
    reconcilePending: failed(
      sql
        .unsafe<{ id: number }>(
          "UPDATE audit SET result = 'unknown', reason = ? WHERE result = 'pending' RETURNING id",
          [OUTCOME_UNKNOWN_REASON],
        )
        .pipe(Effect.map((rows) => rows.length)),
    ),
    listAudit: Effect.fn("AgentStore.listAudit")((input) =>
      logged(
        "read the audit log",
        sql
          .unsafe<AuditRow>("SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT ?", [
            input.beforeId ?? Number.MAX_SAFE_INTEGER,
            input.limit ?? BROWSER_AUDIT_MAX_ROWS,
          ])
          .pipe(
            Effect.map((rows) =>
              rows.flatMap((row) => {
                const entry = auditFromRow(row);
                return entry._tag === "Some" ? [entry.value] : [];
              }),
            ),
          ),
        [] as ReadonlyArray<AgentAuditEntry>,
      ),
    ),
    clearAudit: failed(sql.unsafe("DELETE FROM audit").pipe(Effect.asVoid)),
    loadSessionBindings: Effect.flatMap(Clock.currentTimeMillis, (now) =>
      logged(
        "load session bindings",
        Effect.gen(function* () {
          const rows = yield* sql.unsafe<{
            session_id: string;
            client_id: string;
            bound_at: string;
          }>("SELECT session_id, client_id, bound_at FROM session_bindings");
          const bindings = rows.map((row) => ({
            sessionId: row.session_id,
            clientId: row.client_id,
            boundAt: row.bound_at,
          }));
          for (const binding of bindings.filter((binding) => !isRetained(binding, now)))
            yield* sql.unsafe("DELETE FROM session_bindings WHERE session_id = ?", [
              binding.sessionId,
            ]);
          return bindings.filter((binding) => isRetained(binding, now));
        }),
        [] as ReadonlyArray<SessionBinding>,
      ),
    ),
    bindSession: Effect.fn("AgentStore.bindSession")((binding) =>
      logged(
        "bind a session",
        sql
          .unsafe(
            "INSERT INTO session_bindings (session_id, client_id, bound_at) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET client_id = excluded.client_id, bound_at = excluded.bound_at",
            [binding.sessionId, binding.clientId, binding.boundAt],
          )
          .pipe(Effect.asVoid),
        undefined,
      ),
    ),
  });
};

/**
 * Opens the store. A file database runs every statement on a worker thread, so slow or
 * locked storage delays only the callers waiting on it, never the event loop.
 */
export const makeSqlite = Effect.fn("AgentStore.makeSqlite")(
  function* (filename: string, retention: AuditRetention = AUDIT_RETENTION) {
    const context = yield* Layer.build(
      NodeSqliteClient.layer({ filename, writerWorker: true, readerWorker: false }),
    );
    const sql = Context.get(context, SqlClient.SqlClient);
    yield* setup(sql);
    return makeWithSql(sql, retention);
  },
  Effect.mapError((cause) => new AgentStoreError({ cause })),
);

export const layerMemory = Layer.effect(AgentStore, makeSqlite(":memory:"));

const AGENT_STORE_FILE_NAME = "slp-browser-agents.sqlite";

export const layer = Layer.effect(
  AgentStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* makeSqlite(path.join(config.stateDir, AGENT_STORE_FILE_NAME));
  }),
);
