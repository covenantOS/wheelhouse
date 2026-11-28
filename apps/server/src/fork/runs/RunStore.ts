import type {
  AgentRunId,
  ReplayScript,
  ReplayScriptId,
  RunCheckpoint,
  RunReceipt,
  RunSummary,
  SiteManualEdit,
  StepRecord,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";

import { areaDatabasePath, openAreaSql } from "../areaDatabase.ts";
import {
  applyManualEdit,
  emptyManual,
  type SiteManual,
} from "../../../../../packages/agent-runtime/src/manual.ts";

const migrationStatements = [
  `CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    payload TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS runs_started_at ON runs(started_at DESC)`,
  `CREATE TABLE IF NOT EXISTS run_steps (
    step_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    step_index INTEGER NOT NULL,
    payload TEXT NOT NULL,
    UNIQUE(run_id, step_index)
  )`,
  `CREATE INDEX IF NOT EXISTS run_steps_run ON run_steps(run_id, step_index)`,
  `CREATE TABLE IF NOT EXISTS run_receipts (
    run_id TEXT PRIMARY KEY,
    payload TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS replay_scripts (
    script_id TEXT PRIMARY KEY,
    origin TEXT NOT NULL,
    intent TEXT NOT NULL,
    version INTEGER NOT NULL,
    payload TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS replay_scripts_intent ON replay_scripts(origin, intent, version DESC)`,
  `CREATE TABLE IF NOT EXISTS manual_edits (
    edit_id INTEGER PRIMARY KEY AUTOINCREMENT,
    origin TEXT NOT NULL,
    section TEXT NOT NULL,
    created_at TEXT NOT NULL,
    payload TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS manual_edits_origin ON manual_edits(origin, edit_id)`,
  `CREATE TABLE IF NOT EXISTS run_checkpoints (
    run_id TEXT PRIMARY KEY,
    payload TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sop_drafts (
    run_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    payload TEXT NOT NULL
  )`,
];

interface Row {
  readonly payload: string;
}

const encodePayload = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodePayload = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));

const parse = <T>(row: Row | undefined): T | null =>
  row ? (decodePayload(row.payload) as T) : null;

export class RunStore extends Context.Service<
  RunStore,
  {
    readonly putRun: (summary: RunSummary) => Effect.Effect<void, SqlError.SqlError>;
    readonly getRun: (runId: AgentRunId) => Effect.Effect<RunSummary | null, SqlError.SqlError>;
    readonly listRuns: (
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<RunSummary>, SqlError.SqlError>;
    readonly putStep: (
      runId: AgentRunId,
      step: StepRecord,
    ) => Effect.Effect<void, SqlError.SqlError>;
    readonly steps: (
      runId: AgentRunId,
    ) => Effect.Effect<ReadonlyArray<StepRecord>, SqlError.SqlError>;
    readonly step: (
      stepId: StepRecord["action"]["stepId"],
    ) => Effect.Effect<StepRecord | null, SqlError.SqlError>;
    readonly putReceipt: (receipt: RunReceipt) => Effect.Effect<void, SqlError.SqlError>;
    readonly receipt: (runId: AgentRunId) => Effect.Effect<RunReceipt | null, SqlError.SqlError>;
    readonly putReplay: (script: ReplayScript) => Effect.Effect<void, SqlError.SqlError>;
    readonly replay: (
      scriptId: ReplayScriptId,
    ) => Effect.Effect<ReplayScript | null, SqlError.SqlError>;
    readonly replays: (
      origin?: string,
    ) => Effect.Effect<ReadonlyArray<ReplayScript>, SqlError.SqlError>;
    readonly appendManualEdit: (edit: SiteManualEdit) => Effect.Effect<void, SqlError.SqlError>;
    readonly manual: (
      origin: RunSummary["declaredOrigins"][number],
    ) => Effect.Effect<SiteManual, SqlError.SqlError>;
    readonly putCheckpoint: (checkpoint: RunCheckpoint) => Effect.Effect<void, SqlError.SqlError>;
    readonly checkpoint: (
      runId: AgentRunId,
    ) => Effect.Effect<RunCheckpoint | null, SqlError.SqlError>;
    readonly putSopDraft: (
      runId: AgentRunId,
      result: unknown,
    ) => Effect.Effect<void, SqlError.SqlError>;
    readonly sopDraft: (runId: AgentRunId) => Effect.Effect<unknown | null, SqlError.SqlError>;
  }
>()("t3/fork/runs/RunStore") {}

const make = Effect.fn("RunStore.make")(function* (filename: string) {
  const sql = yield* openAreaSql(
    filename,
    migrationStatements.map((statement, index) => ({ version: index + 1, sql: statement })),
    "runs",
  );
  const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
  return RunStore.of({
    putRun: Effect.fn("RunStore.putRun")((summary) =>
      sql`INSERT INTO runs (run_id, state, started_at, finished_at, payload)
          VALUES (${summary.runId}, ${summary.state}, ${summary.startedAt}, ${summary.finishedAt}, ${encodePayload(summary)})
          ON CONFLICT(run_id) DO UPDATE SET state=excluded.state, finished_at=excluded.finished_at, payload=excluded.payload`.pipe(
        Effect.asVoid,
      ),
    ),
    getRun: Effect.fn("RunStore.getRun")((runId) =>
      sql<Row>`SELECT payload FROM runs WHERE run_id=${runId}`.pipe(
        Effect.map((rows) => parse<RunSummary>(rows[0])),
      ),
    ),
    listRuns: Effect.fn("RunStore.listRuns")((limit = 100) =>
      sql<Row>`SELECT payload FROM runs ORDER BY started_at DESC LIMIT ${Math.max(1, Math.min(limit, 500))}`.pipe(
        Effect.map((rows) => rows.map((row) => decodePayload(row.payload) as RunSummary)),
      ),
    ),
    putStep: Effect.fn("RunStore.putStep")((runId, step) =>
      sql`INSERT INTO run_steps (step_id, run_id, step_index, payload)
          VALUES (${step.action.stepId}, ${runId}, ${step.index}, ${encodePayload(step)})
          ON CONFLICT(step_id) DO UPDATE SET payload=excluded.payload`.pipe(Effect.asVoid),
    ),
    steps: Effect.fn("RunStore.steps")((runId) =>
      sql<Row>`SELECT payload FROM run_steps WHERE run_id=${runId} ORDER BY step_index ASC`.pipe(
        Effect.map((rows) => rows.map((row) => decodePayload(row.payload) as StepRecord)),
      ),
    ),
    step: Effect.fn("RunStore.step")((stepId) =>
      sql<Row>`SELECT payload FROM run_steps WHERE step_id=${stepId}`.pipe(
        Effect.map((rows) => parse<StepRecord>(rows[0])),
      ),
    ),
    putReceipt: Effect.fn("RunStore.putReceipt")((receipt) =>
      sql`INSERT INTO run_receipts (run_id, payload) VALUES (${receipt.runId}, ${encodePayload(receipt)})
          ON CONFLICT(run_id) DO UPDATE SET payload=excluded.payload`.pipe(Effect.asVoid),
    ),
    receipt: Effect.fn("RunStore.receipt")((runId) =>
      sql<Row>`SELECT payload FROM run_receipts WHERE run_id=${runId}`.pipe(
        Effect.map((rows) => parse<RunReceipt>(rows[0])),
      ),
    ),
    putReplay: Effect.fn("RunStore.putReplay")((script) =>
      sql`INSERT INTO replay_scripts (script_id, origin, intent, version, payload)
          VALUES (${script.id}, ${script.origin}, ${script.intent}, ${script.version}, ${encodePayload(script)})
          ON CONFLICT(script_id) DO UPDATE SET version=excluded.version, payload=excluded.payload`.pipe(
        Effect.asVoid,
      ),
    ),
    replay: Effect.fn("RunStore.replay")((scriptId) =>
      sql<Row>`SELECT payload FROM replay_scripts WHERE script_id=${scriptId}`.pipe(
        Effect.map((rows) => parse<ReplayScript>(rows[0])),
      ),
    ),
    replays: Effect.fn("RunStore.replays")((origin) =>
      (origin
        ? sql<Row>`SELECT payload FROM replay_scripts WHERE origin=${origin} ORDER BY version DESC`
        : sql<Row>`SELECT payload FROM replay_scripts ORDER BY origin, intent, version DESC`
      ).pipe(Effect.map((rows) => rows.map((row) => decodePayload(row.payload) as ReplayScript))),
    ),
    appendManualEdit: Effect.fn("RunStore.appendManualEdit")(function* (edit) {
      const createdAt = iso(yield* Clock.currentTimeMillis);
      yield* sql`INSERT INTO manual_edits (origin, section, created_at, payload)
          VALUES (${edit.origin}, ${edit.section}, ${createdAt}, ${encodePayload(edit)})`.pipe(
        Effect.asVoid,
      );
    }),
    manual: Effect.fn("RunStore.manual")((origin) =>
      sql<Row>`SELECT payload FROM manual_edits WHERE origin=${origin} ORDER BY edit_id ASC`.pipe(
        Effect.map((rows) => {
          const edits = rows.map((row) => decodePayload(row.payload) as SiteManualEdit);
          return edits.reduce<SiteManual>(
            (manual, edit) => applyManualEdit(manual, edit),
            emptyManual(origin),
          );
        }),
      ),
    ),
    putCheckpoint: Effect.fn("RunStore.putCheckpoint")((checkpoint) =>
      sql`INSERT INTO run_checkpoints (run_id, payload) VALUES (${checkpoint.runId}, ${encodePayload(checkpoint)})
          ON CONFLICT(run_id) DO UPDATE SET payload=excluded.payload`.pipe(Effect.asVoid),
    ),
    checkpoint: Effect.fn("RunStore.checkpoint")((runId) =>
      sql<Row>`SELECT payload FROM run_checkpoints WHERE run_id=${runId}`.pipe(
        Effect.map((rows) => parse<RunCheckpoint>(rows[0])),
      ),
    ),
    putSopDraft: Effect.fn("RunStore.putSopDraft")(function* (runId, result) {
      const createdAt = iso(yield* Clock.currentTimeMillis);
      yield* sql`INSERT INTO sop_drafts (run_id, created_at, payload) VALUES (${runId}, ${createdAt}, ${encodePayload(result)})
          ON CONFLICT(run_id) DO UPDATE SET payload=excluded.payload, created_at=excluded.created_at`.pipe(
        Effect.asVoid,
      );
    }),
    sopDraft: Effect.fn("RunStore.sopDraft")((runId) =>
      sql<Row>`SELECT payload FROM sop_drafts WHERE run_id=${runId}`.pipe(
        Effect.map((rows) => parse<unknown>(rows[0])),
      ),
    ),
  });
});

export const layer = Layer.effect(RunStore, Effect.flatMap(areaDatabasePath("runs"), make));

export const openForTest = Layer.effect(RunStore, make(":memory:"));
