import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  SyncPullRequest,
  SyncPullResult,
  SyncPushRequest,
  SyncPushResult,
  type SyncCursor,
  type SyncOp,
} from "@t3tools/contracts";

import { areaDatabasePath, openAreaSql, type AreaMigration } from "../areaDatabase.ts";

export class SyncHubError extends Schema.TaggedError<SyncHubError>()("SyncHubError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

/**
 * Append-only op log. A push that loses to the current winner for its (kind, recordId, field) is
 * dropped, because the hybrid logical clock is a total order: an op that loses now loses forever.
 * Pull replays winners in arrival order and the client applies last-writer-wins per field, so a
 * late-arriving older op can never overwrite a newer one on any machine.
 */
export const SYNC_HUB_MIGRATIONS: ReadonlyArray<AreaMigration> = [
  {
    version: 1,
    sql: `
CREATE TABLE IF NOT EXISTS sync_ops (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  recordId TEXT NOT NULL,
  field TEXT NOT NULL DEFAULT '',
  value TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  hlc TEXT NOT NULL,
  machine TEXT NOT NULL,
  receivedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sync_ops_key ON sync_ops(kind, recordId, field, hlc);
CREATE INDEX IF NOT EXISTS sync_ops_seq ON sync_ops(seq);
`,
  },
];

const cursorOf = (seq: number): SyncCursor => `seq:${String(seq)}` as SyncCursor;

const seqOf = (cursor: SyncCursor | null): number => {
  if (cursor === null) return 0;
  const value = Number(cursor.slice("seq:".length));
  return Number.isFinite(value) && value >= 0 ? value : 0;
};

const fieldKey = (field: string | null): string => field ?? "";

const SyncValueJson = Schema.fromJsonString(Schema.Unknown);
const encodeValue = Schema.encodeSync(SyncValueJson);

interface OpRow {
  readonly seq: number;
  readonly kind: string;
  readonly recordId: string;
  readonly field: string;
  readonly value: string | null;
  readonly deleted: number;
  readonly hlc: string;
  readonly machine: string;
}

const toOp = (row: OpRow): SyncOp => ({
  kind: row.kind as SyncOp["kind"],
  recordId: row.recordId as SyncOp["recordId"],
  field: row.field === "" ? null : (row.field as SyncOp["field"]),
  value: row.value === null ? null : (JSON.parse(row.value) as SyncOp["value"]),
  deleted: row.deleted === 1,
  hlc: row.hlc as SyncOp["hlc"],
  machine: row.machine as SyncOp["machine"],
});

export interface SyncHubService {
  readonly push: (request: SyncPushRequest) => Effect.Effect<SyncPushResult, SyncHubError>;
  readonly pull: (request: SyncPullRequest) => Effect.Effect<SyncPullResult, SyncHubError>;
  readonly head: () => Effect.Effect<
    { readonly ops: number; readonly cursor: SyncCursor },
    SyncHubError
  >;
}

export class SyncHub extends Context.Service<SyncHub, SyncHubService>()("t3/fork/sync/SyncHub") {}

const fail = (operation: string) => (cause: unknown) =>
  new SyncHubError({ operation, message: String(cause) });

export const makeSyncHub = (sql: SqlClient.SqlClient): SyncHubService => {
  const push: SyncHubService["push"] = Effect.fn("SyncHub.push")(
    function* (request) {
      let accepted = 0;
      let superseded = 0;
      const receivedAt = DateTime.formatIso(yield* DateTime.now);
      for (const op of request.ops) {
        const field = fieldKey(op.field);
        const winner = yield* sql<{ hlc: string }>`
        SELECT hlc FROM sync_ops
        WHERE kind = ${op.kind} AND recordId = ${op.recordId} AND field = ${field}
        ORDER BY hlc DESC LIMIT 1`;
        const current = winner[0]?.hlc;
        if (current !== undefined && op.hlc <= current) {
          superseded += 1;
          continue;
        }
        yield* sql`INSERT INTO sync_ops (kind, recordId, field, value, deleted, hlc, machine, receivedAt)
        VALUES (${op.kind}, ${op.recordId}, ${field}, ${encodeValue(op.value)}, ${op.deleted ? 1 : 0},
          ${op.hlc}, ${op.machine}, ${receivedAt})`;
        accepted += 1;
      }
      const head = yield* sql<{ seq: number | null }>`SELECT MAX(seq) AS seq FROM sync_ops`;
      return {
        accepted,
        superseded,
        cursor: cursorOf(head[0]?.seq ?? 0),
      } satisfies SyncPushResult;
    },
    Effect.mapError(fail("push")),
  );

  const pull: SyncHubService["pull"] = Effect.fn("SyncHub.pull")(
    function* (request) {
      const since = seqOf(request.since);
      const limit = Math.max(1, Math.min(request.limit, 1_000));
      const rows = yield* sql<OpRow>`
      SELECT seq, kind, recordId, field, value, deleted, hlc, machine FROM sync_ops
      WHERE seq > ${since} ORDER BY seq ASC LIMIT ${limit + 1}`;
      const page = rows.slice(0, limit);
      const more = rows.length > limit;
      const last = page[page.length - 1]?.seq ?? since;
      return {
        ops: page.map(toOp),
        cursor: cursorOf(last),
        more,
      } satisfies SyncPullResult;
    },
    Effect.mapError(fail("pull")),
  );

  const head: SyncHubService["head"] = Effect.fn("SyncHub.head")(
    function* () {
      const rows = yield* sql<{ seq: number | null; count: number }>`
      SELECT MAX(seq) AS seq, COUNT(*) AS count FROM sync_ops`;
      return { ops: rows[0]?.count ?? 0, cursor: cursorOf(rows[0]?.seq ?? 0) };
    },
    Effect.mapError(fail("head")),
  );

  return { push, pull, head };
};

export const layer = Layer.effect(
  SyncHub,
  Effect.gen(function* () {
    const sql = yield* openAreaSql(yield* areaDatabasePath("sync"), SYNC_HUB_MIGRATIONS, "sync");
    return SyncHub.of(makeSyncHub(sql));
  }).pipe(Effect.mapError(fail("open"))),
).pipe(Layer.provide(NodeServices.layer));
