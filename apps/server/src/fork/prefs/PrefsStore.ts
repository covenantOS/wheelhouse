/**
 * `prefs.sqlite` (`<stateDir>/slp-browser/`): per-site preferences recording which space, profile
 * or account to use on a site, default choices, and habits mined from repeated answers. Values
 * are JSON; secrets never belong here, and only explicit user actions write them, never an agent.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { JsonValue } from "@t3tools/contracts";

import { openAreaSql, type AreaMigration } from "../areaDatabase.ts";

const MIGRATIONS: ReadonlyArray<AreaMigration> = [
  {
    version: 1,
    sql: `
      CREATE TABLE site_prefs (
        origin TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        source TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (origin, key)
      );
      CREATE TABLE pref_habits (
        origin TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        count INTEGER NOT NULL,
        last_at TEXT NOT NULL,
        PRIMARY KEY (origin, key, value)
      );
    `,
  },
];

export type PrefSource = "will" | "answer" | "habit";

export interface SitePref {
  readonly origin: string;
  readonly key: string;
  readonly value: JsonValue;
  readonly source: PrefSource;
  readonly updatedAt: string;
}

export const HABIT_PROMOTE_AT = 3;

interface PrefRow {
  readonly origin: string;
  readonly key: string;
  readonly value: string;
  readonly source: string;
  readonly updated_at: string;
}

const PrefValueJson = Schema.fromJsonString(Schema.Unknown);
const encodePrefValue = Schema.encodeSync(PrefValueJson);
const decodePrefValue = Schema.decodeUnknownOption(PrefValueJson);

const toPref = (row: PrefRow): SitePref => ({
  origin: row.origin,
  key: row.key,
  value: Option.getOrElse(decodePrefValue(row.value), () => null) as JsonValue,
  source: row.source as PrefSource,
  updatedAt: row.updated_at,
});

export const openPrefsStore = Effect.fn("prefs.openStore")(function* (filename: string) {
  const sql = yield* openAreaSql(filename, MIGRATIONS, "prefs");

  const read = Effect.fn("prefs.read")(function* (origin: string) {
    const rows =
      yield* sql<PrefRow>`SELECT * FROM site_prefs WHERE origin = ${origin} ORDER BY key`;
    return rows.map(toPref);
  });

  const set = Effect.fn("prefs.set")(function* (
    origin: string,
    key: string,
    value: JsonValue,
    source: PrefSource,
    nowIso: string,
  ) {
    yield* sql`
      INSERT INTO site_prefs (origin, key, value, source, updated_at)
      VALUES (${origin}, ${key}, ${encodePrefValue(value)}, ${source}, ${nowIso})
      ON CONFLICT(origin, key) DO UPDATE SET
        value = excluded.value, source = excluded.source, updated_at = excluded.updated_at
    `;
  });

  const remove = Effect.fn("prefs.remove")(function* (origin: string, key: string) {
    yield* sql`DELETE FROM site_prefs WHERE origin = ${origin} AND key = ${key}`;
  });

  /** Counts one answer; at the promote threshold the habit becomes a preference. */
  const learn = Effect.fn("prefs.learn")(function* (
    origin: string,
    key: string,
    value: JsonValue,
    nowIso: string,
  ) {
    const text = encodePrefValue(value);
    yield* sql`
      INSERT INTO pref_habits (origin, key, value, count, last_at)
      VALUES (${origin}, ${key}, ${text}, 1, ${nowIso})
      ON CONFLICT(origin, key, value) DO UPDATE SET count = count + 1, last_at = excluded.last_at
    `;
    const rows = yield* sql<{ count: number }>`
      SELECT count FROM pref_habits WHERE origin = ${origin} AND key = ${key} AND value = ${text}
    `;
    const count = rows[0]?.count ?? 0;
    if (count >= HABIT_PROMOTE_AT) {
      const existing = yield* sql<PrefRow>`
        SELECT * FROM site_prefs WHERE origin = ${origin} AND key = ${key}
      `;
      if (existing[0] === undefined || existing[0].source === "habit") {
        yield* set(origin, key, value, "habit", nowIso);
        return { count, promoted: true };
      }
    }
    return { count, promoted: false };
  });

  const origins = Effect.fn("prefs.origins")(function* () {
    const rows = yield* sql<{
      origin: string;
    }>`SELECT DISTINCT origin FROM site_prefs ORDER BY origin`;
    return rows.map((row) => row.origin);
  });

  return { read, set, remove, learn, origins };
});

export type PrefsStore = Effect.Success<ReturnType<typeof openPrefsStore>>;
