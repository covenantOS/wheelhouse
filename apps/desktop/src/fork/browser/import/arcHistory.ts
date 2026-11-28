import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import type { BrowserHistoryTransition } from "@t3tools/contracts";

import { snapshotCookieDatabase } from "../../../preview/BrowserImport/CookieDatabase.ts";

export interface ArcHistoryRow {
  readonly url: string;
  readonly title: string;
  readonly visitedAt: number;
  readonly transition: BrowserHistoryTransition;
}

const VisitRow = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
  visit_time_ms: Schema.Number,
  transition: Schema.Number,
});
const decodeVisitRows = Schema.decodeUnknownEffect(Schema.Array(VisitRow));

const WEBKIT_EPOCH_OFFSET_MS = 11_644_473_600_000;
const REDIRECT_BIT = 0x80000000;
const CORE_MASK = 0xff;

/** Chromium's `PageTransition` core types, narrowed to the transitions the store records. */
/** @public */
export const historyTransition = (transition: number): BrowserHistoryTransition => {
  if ((transition & REDIRECT_BIT) !== 0) return "redirect";
  switch (transition & CORE_MASK) {
    case 0:
      return "link";
    case 1:
      return "typed";
    case 8:
      return "reload";
    default:
      return "other";
  }
};

/** @public */
export const readArcHistoryDatabase = Effect.fn("ArcImport.readArcHistoryDatabase")(function* (
  databasePath: string,
  limit: number,
) {
  const snapshotPath = yield* snapshotCookieDatabase(databasePath, "t3code-arc-history-");
  const rows = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql`select 1 from sqlite_master where type = 'table' and name = 'visits'`;
    if (tables.length === 0) return [];
    return yield* decodeVisitRows(
      yield* sql`select urls.url as url, urls.title as title,
            visits.visit_time / 1000 as visit_time_ms, visits.transition as transition
          from visits join urls on urls.id = visits.url
          where urls.url like 'http%'
          order by visits.visit_time desc
          limit ${limit}`,
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: snapshotPath, readonly: true })));

  const out: Array<ArcHistoryRow> = [];
  for (const row of rows) {
    const visitedAt = Math.round(row.visit_time_ms) - WEBKIT_EPOCH_OFFSET_MS;
    if (!Number.isFinite(visitedAt) || visitedAt <= 0) continue;
    out.push({
      url: row.url,
      title: row.title,
      visitedAt,
      transition: historyTransition(row.transition),
    });
  }
  return out;
});

/** Reads every profile's `History`, newest first, capped per profile. */
export const readArcHistory = Effect.fn("ArcImport.readArcHistory")(function* (input: {
  readonly profilePaths: ReadonlyArray<string>;
  readonly perProfileLimit: number;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rows: Array<ArcHistoryRow> = [];
  let profilesRead = 0;
  for (const profilePath of input.profilePaths) {
    const databasePath = path.join(profilePath, "History");
    if (!(yield* fileSystem.exists(databasePath))) continue;
    const read = yield* readArcHistoryDatabase(databasePath, input.perProfileLimit).pipe(
      Effect.catch(() => Effect.void),
    );
    if (read === undefined) continue;
    profilesRead += 1;
    rows.push(...read);
  }
  return { rows, profilesRead };
});

/** Visit count only, for the import wizard's dry run. */
export const countArcHistory = Effect.fn("ArcImport.countArcHistory")(function* (
  profilePaths: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let total = 0;
  for (const profilePath of profilePaths) {
    const databasePath = path.join(profilePath, "History");
    if (!(yield* fileSystem.exists(databasePath))) continue;
    const count = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tables =
        yield* sql`select 1 from sqlite_master where type = 'table' and name = 'visits'`;
      if (tables.length === 0) return 0;
      const rows =
        yield* sql`select count(*) as total from visits join urls on urls.id = visits.url where urls.url like 'http%'`;
      const first = rows[0] as { total?: unknown } | undefined;
      return typeof first?.total === "number" ? first.total : 0;
    }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: databasePath, readonly: true })),
      Effect.orElseSucceed(() => 0),
    );
    total += count;
  }
  return total;
});
