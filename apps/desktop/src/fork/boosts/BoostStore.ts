import type * as NodeSqlite from "node:sqlite";

import type { Boost, BoostId, BrowserOrigin as BrowserOriginSchema } from "@t3tools/contracts";

type BrowserOrigin = typeof BrowserOriginSchema.Type;

export type BoostDatabase = Pick<NodeSqlite.DatabaseSync, "exec" | "prepare">;

const ENSURE = `
CREATE TABLE IF NOT EXISTS boosts (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  name TEXT NOT NULL,
  css TEXT,
  js TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  author TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS boosts_origin ON boosts(origin);
`;

interface RawBoost {
  readonly id: string;
  readonly origin: string;
  readonly name: string;
  readonly css: string | null;
  readonly js: string | null;
  readonly enabled: number;
  readonly author: string;
  readonly updatedAt: string;
}

const toBoost = (row: RawBoost): Boost => ({
  id: row.id as BoostId,
  origin: row.origin as BrowserOrigin,
  name: row.name,
  css: row.css,
  js: row.js,
  enabled: row.enabled === 1,
  author: row.author === "agent" ? "agent" : "will",
  updatedAt: row.updatedAt,
});

export interface BoostWriteInput {
  readonly id: BoostId;
  readonly origin: BrowserOrigin;
  readonly name: string;
  readonly css: string | null;
  readonly js: string | null;
  readonly author: Boost["author"];
  readonly enabled?: boolean;
  readonly updatedAt: string;
}

/**
 * Boosts live in the browser store's `boosts` table (migration 3), one row per site script. The
 * table is the source of truth across restarts; the injector reads it on every attach.
 */
export class BoostStore {
  private readonly db: BoostDatabase;

  constructor(db: BoostDatabase) {
    this.db = db;
    db.exec(ENSURE);
  }

  list(origin?: BrowserOrigin): ReadonlyArray<Boost> {
    const rows = (origin === undefined
      ? this.db.prepare("SELECT * FROM boosts ORDER BY origin ASC, name ASC").all()
      : this.db
          .prepare("SELECT * FROM boosts WHERE origin = ? ORDER BY name ASC")
          .all(origin)) as unknown as RawBoost[];
    return rows.map(toBoost);
  }

  enabledFor(origin: BrowserOrigin): ReadonlyArray<Boost> {
    return this.list(origin).filter((boost) => boost.enabled);
  }

  get(id: BoostId): Boost | null {
    const row = this.db.prepare("SELECT * FROM boosts WHERE id = ?").get(id) as
      | RawBoost
      | undefined;
    return row === undefined ? null : toBoost(row);
  }

  write(input: BoostWriteInput): Boost {
    this.db
      .prepare(
        `INSERT INTO boosts (id, origin, name, css, js, enabled, author, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET origin = excluded.origin, name = excluded.name,
           css = excluded.css, js = excluded.js, enabled = excluded.enabled,
           author = excluded.author, updatedAt = excluded.updatedAt`,
      )
      .run(
        input.id,
        input.origin,
        input.name,
        input.css,
        input.js,
        (input.enabled ?? true) ? 1 : 0,
        input.author,
        input.updatedAt,
      );
    const written = this.get(input.id);
    if (written === null) throw new Error(`Boost ${input.id} did not persist.`);
    return written;
  }

  setEnabled(id: BoostId, enabled: boolean, updatedAt: string): void {
    this.db
      .prepare("UPDATE boosts SET enabled = ?, updatedAt = ? WHERE id = ?")
      .run(enabled ? 1 : 0, updatedAt, id);
  }

  remove(id: BoostId): void {
    this.db.prepare("DELETE FROM boosts WHERE id = ?").run(id);
  }
}
