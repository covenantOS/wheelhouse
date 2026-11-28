// @effect-diagnostics globalDate:off - the sync log stamps wall-clock time.
import type * as NodeSqlite from "node:sqlite";

import {
  syncOpWins,
  type HybridLogicalClock,
  type SyncOp,
  type SyncRecordKind,
  type WheelhouseMachine,
} from "@t3tools/contracts";

/** The slice of `node:sqlite`'s `DatabaseSync` the sync log uses; tests pass an in-memory one. */
export type SyncDatabase = Pick<NodeSqlite.DatabaseSync, "exec" | "prepare">;

export interface SyncLogRow {
  readonly seq: number;
  readonly op: SyncOp;
  readonly pushedAt: string | null;
}

const ENSURE = `
CREATE TABLE IF NOT EXISTS sync_ops (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  recordId TEXT NOT NULL,
  field TEXT,
  value TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  hlc TEXT NOT NULL,
  machine TEXT NOT NULL,
  pushedAt TEXT
);
CREATE INDEX IF NOT EXISTS sync_ops_record ON sync_ops(kind, recordId, field, hlc);
CREATE INDEX IF NOT EXISTS sync_ops_unpushed ON sync_ops(seq) WHERE pushedAt IS NULL;
CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_id_map (
  kind TEXT NOT NULL,
  remoteId TEXT NOT NULL,
  localId TEXT NOT NULL,
  PRIMARY KEY (kind, remoteId)
);
`;

interface RawRow {
  readonly seq: number;
  readonly kind: string;
  readonly recordId: string;
  readonly field: string | null;
  readonly value: string | null;
  readonly deleted: number;
  readonly hlc: string;
  readonly machine: string;
  readonly pushedAt: string | null;
}

const toRow = (raw: RawRow): SyncLogRow => ({
  seq: raw.seq,
  pushedAt: raw.pushedAt,
  op: {
    kind: raw.kind as SyncRecordKind,
    recordId: raw.recordId as SyncOp["recordId"],
    field: raw.field as SyncOp["field"],
    value: raw.value === null ? null : (JSON.parse(raw.value) as SyncOp["value"]),
    deleted: raw.deleted === 1,
    hlc: raw.hlc as HybridLogicalClock,
    machine: raw.machine as WheelhouseMachine,
  },
});

/**
 * The local half of sync: every local edit appends an op here, and every remote op that wins is
 * appended too, so the log is the machine's own record of what it knows. `winners` is the current
 * value per (kind, recordId, field), which is what a pull compares against.
 */
export class SyncLog {
  private readonly db: SyncDatabase;

  constructor(db: SyncDatabase) {
    this.db = db;
    db.exec(ENSURE);
  }

  append(op: SyncOp, pushedAt: string | null = null): number {
    const result = this.db
      .prepare(
        `INSERT INTO sync_ops (kind, recordId, field, value, deleted, hlc, machine, pushedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        op.kind,
        op.recordId,
        op.field,
        JSON.stringify(op.value),
        op.deleted ? 1 : 0,
        op.hlc,
        op.machine,
        pushedAt,
      );
    return Number(result.lastInsertRowid);
  }

  /** Appends a remote op only when it beats what this machine already knows for that field. */
  acceptRemote(op: SyncOp): boolean {
    const current = this.winner(op.kind, op.recordId, op.field);
    if (!syncOpWins(op, current)) return false;
    this.append(op, new Date().toISOString());
    return true;
  }

  winner(kind: SyncRecordKind, recordId: string, field: string | null): SyncOp | undefined {
    const row = this.db
      .prepare(
        `SELECT seq, kind, recordId, field, value, deleted, hlc, machine, pushedAt FROM sync_ops
         WHERE kind = ? AND recordId = ? AND field IS ? ORDER BY hlc DESC LIMIT 1`,
      )
      .get(kind, recordId, field) as RawRow | undefined;
    return row === undefined ? undefined : toRow(row).op;
  }

  winners(): ReadonlyArray<SyncOp> {
    const rows = this.db
      .prepare(
        `SELECT seq, kind, recordId, field, value, deleted, hlc, machine, pushedAt FROM sync_ops AS a
         WHERE hlc = (SELECT MAX(hlc) FROM sync_ops AS b
                      WHERE b.kind = a.kind AND b.recordId = a.recordId AND b.field IS a.field)
         ORDER BY seq ASC`,
      )
      .all() as unknown as RawRow[];
    return rows.map((row) => toRow(row).op);
  }

  unpushed(limit: number): ReadonlyArray<SyncLogRow> {
    const rows = this.db
      .prepare(
        `SELECT seq, kind, recordId, field, value, deleted, hlc, machine, pushedAt FROM sync_ops
         WHERE pushedAt IS NULL ORDER BY seq ASC LIMIT ?`,
      )
      .all(limit) as unknown as RawRow[];
    return rows.map(toRow);
  }

  markPushed(seqs: ReadonlyArray<number>, at = new Date().toISOString()): void {
    const statement = this.db.prepare("UPDATE sync_ops SET pushedAt = ? WHERE seq = ?");
    for (const seq of seqs) statement.run(at, seq);
  }

  pendingCount(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM sync_ops WHERE pushedAt IS NULL")
      .get() as { count: number };
    return row.count;
  }

  /**
   * The store mints its own ids, so a record created by a pull gets a local id and the map keeps
   * the remote id pointing at it so both machines stay aligned on one record.
   */
  mapId(kind: SyncRecordKind, remoteId: string, localId: string): void {
    this.db
      .prepare(
        "INSERT INTO sync_id_map (kind, remoteId, localId) VALUES (?, ?, ?) ON CONFLICT(kind, remoteId) DO UPDATE SET localId = excluded.localId",
      )
      .run(kind, remoteId, localId);
  }

  localId(kind: SyncRecordKind, remoteId: string): string | null {
    const row = this.db
      .prepare("SELECT localId FROM sync_id_map WHERE kind = ? AND remoteId = ?")
      .get(kind, remoteId) as { localId: string } | undefined;
    return row?.localId ?? null;
  }

  getState(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM sync_state WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setState(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  /**
   * The winning field set for one record. A whole-record tombstone (no field, `deleted`) wins when
   * it is the newest op for the record; a field tombstone clears that one field.
   */
  recordState(
    kind: SyncRecordKind,
    recordId: string,
  ): { readonly fields: Record<string, unknown>; readonly deleted: boolean } {
    const rows = this.db
      .prepare(
        `SELECT seq, kind, recordId, field, value, deleted, hlc, machine, pushedAt FROM sync_ops
         WHERE kind = ? AND recordId = ? ORDER BY hlc ASC`,
      )
      .all(kind, recordId) as unknown as RawRow[];
    const fields: Record<string, unknown> = {};
    let deleted = false;
    let newest = "";
    for (const row of rows) {
      const op = toRow(row).op;
      if (op.hlc > newest) newest = op.hlc;
      if (op.field === null) {
        if (op.deleted) deleted = true;
        else if (op.value !== null && typeof op.value === "object") {
          Object.assign(fields, op.value as Record<string, unknown>);
        }
        continue;
      }
      if (op.deleted) delete fields[op.field];
      else fields[op.field] = op.value;
    }
    const tombstone = rows.find((row) => row.field === null && row.deleted === 1);
    return { fields, deleted: deleted && tombstone !== undefined && tombstone.hlc === newest };
  }

  /** Tombstones and field writes for one record, newest first; used by "continue here". */
  historyFor(kind: SyncRecordKind, recordId: string): ReadonlyArray<SyncOp> {
    const rows = this.db
      .prepare(
        `SELECT seq, kind, recordId, field, value, deleted, hlc, machine, pushedAt FROM sync_ops
         WHERE kind = ? AND recordId = ? ORDER BY seq DESC`,
      )
      .all(kind, recordId) as unknown as RawRow[];
    return rows.map((row) => toRow(row).op);
  }
}
