import * as NodeSqlite from "node:sqlite";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import type { WheelhouseArea } from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";

/** @public */
export const AREA_DATABASE_DIRECTORY = "slp-browser";

/** Single shared SQLite file for all Wave 2 areas, Policy Firewall rules, and Action Receipts. */
export const KEYSTONE_DATABASE_FILE = "wheelhouse-keystone.sqlite";

export interface AreaMigration {
  readonly version: number;
  readonly sql: string;
}

export interface AreaDatabaseStats {
  readonly openDatabases: number;
  readonly activeWorkerThreads: number;
  readonly totalHandles: number;
  readonly areas: ReadonlyArray<string>;
}

/**
 * `<stateDir>/slp-browser/wheelhouse-keystone.sqlite`: one shared lean SQLite file for all Wave 2
 * areas and Keystone state so startup never spawns per-area worker threads.
 * @public
 */
export const areaDatabasePath = Effect.fn("areaDatabasePath")(function* (_area: WheelhouseArea) {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return path.join(config.stateDir, AREA_DATABASE_DIRECTORY, KEYSTONE_DATABASE_FILE);
});

const SEMI = 0;
const WS = 1;
const OTHER = 2;
const EXPLAIN = 3;
const CREATE = 4;
const TEMP = 5;
const TRIGGER = 6;
const END = 7;

const COMPLETE_TRANSITIONS: ReadonlyArray<ReadonlyArray<number>> = [
  [1, 0, 2, 3, 4, 2, 2, 2],
  [1, 1, 2, 3, 4, 2, 2, 2],
  [1, 2, 2, 2, 2, 2, 2, 2],
  [1, 3, 3, 2, 4, 2, 2, 2],
  [1, 4, 2, 2, 2, 4, 5, 2],
  [6, 5, 5, 5, 5, 5, 5, 5],
  [6, 6, 5, 5, 5, 5, 5, 7],
  [1, 7, 5, 5, 5, 5, 5, 5],
];

const KEYWORD_TOKENS: Readonly<Record<string, number>> = {
  explain: EXPLAIN,
  create: CREATE,
  temp: TEMP,
  temporary: TEMP,
  trigger: TRIGGER,
  end: END,
};

const isIdChar = (char: string) => /[A-Za-z0-9_$]/.test(char) || char.charCodeAt(0) >= 0x80;

/**
 * Splits a migration the way SQLite's `sqlite3_complete` reads it: semicolons in literals,
 * comments and trigger bodies stay inside their statement; comment-only pieces are dropped.
 * @public
 */
export const splitSqlStatements = (text: string): ReadonlyArray<string> => {
  const statements: string[] = [];
  let state = 0;
  let start = 0;
  let meaningful = false;
  let index = 0;
  const emit = (end: number) => {
    if (meaningful) statements.push(text.slice(start, end).trim());
    start = end + 1;
    meaningful = false;
  };
  while (index < text.length) {
    const char = text[index]!;
    let token: number;
    let next = index + 1;
    if (char === ";") {
      token = SEMI;
    } else if (/\s/.test(char)) {
      token = WS;
    } else if (char === "/" && text[index + 1] === "*") {
      const close = text.indexOf("*/", index + 2);
      next = close === -1 ? text.length : close + 2;
      token = WS;
    } else if (char === "-" && text[index + 1] === "-") {
      const newline = text.indexOf("\n", index + 2);
      next = newline === -1 ? text.length : newline + 1;
      token = WS;
    } else if (char === "[") {
      const close = text.indexOf("]", index + 1);
      next = close === -1 ? text.length : close + 1;
      token = OTHER;
    } else if (char === "`" || char === '"' || char === "'") {
      const close = text.indexOf(char, index + 1);
      next = close === -1 ? text.length : close + 1;
      token = OTHER;
    } else if (isIdChar(char)) {
      while (next < text.length && isIdChar(text[next]!)) next += 1;
      token = KEYWORD_TOKENS[text.slice(index, next).toLowerCase()] ?? OTHER;
    } else {
      token = OTHER;
    }
    const previous = state;
    state = COMPLETE_TRANSITIONS[state]![token]!;
    if (token === SEMI && state === 1) {
      if (previous !== 0 && previous !== 1) meaningful = true;
      emit(index);
    } else if (token !== WS) {
      meaningful = true;
    }
    index = next;
  }
  if (meaningful) statements.push(text.slice(start).trim());
  return statements;
};

const schemaVersionKey = (namespace?: string) =>
  namespace === undefined ? "schema_version" : `schema_version:${namespace}`;

/**
 * Applies migrations above the stored `area_meta` version key, each in its own transaction.
 * @public
 */
export const applyAreaMigrations = Effect.fn("applyAreaMigrations")(function* (
  sql: SqlClient.SqlClient,
  migrations: ReadonlyArray<AreaMigration>,
  namespace?: string,
) {
  const versionKey = schemaVersionKey(namespace);
  yield* sql`CREATE TABLE IF NOT EXISTS area_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
  const rows = yield* sql<{
    value: string;
  }>`SELECT value FROM area_meta WHERE key = ${versionKey}`;
  const applied = Number(rows[0]?.value ?? "0");
  for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
    if (migration.version <= applied) continue;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const statement of splitSqlStatements(migration.sql)) {
          yield* sql.unsafe(statement);
        }
        yield* sql`INSERT INTO area_meta (key, value) VALUES (${versionKey}, ${String(migration.version)})
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
      }),
    );
  }
});

interface SharedDatabaseEntry {
  readonly sql: SqlClient.SqlClient;
  readonly closeScope: Scope.Closeable;
  readonly areas: Set<string>;
  refs: number;
}

const sharedDatabases = new Map<string, SharedDatabaseEntry>();
const poolLock = Semaphore.makeUnsafe(1);

export const activeAreaDatabaseStats = (): AreaDatabaseStats => {
  let totalHandles = 0;
  const areas = new Set<string>();
  for (const entry of sharedDatabases.values()) {
    totalHandles += entry.refs;
    for (const area of entry.areas) areas.add(area);
  }
  return {
    openDatabases: sharedDatabases.size,
    activeWorkerThreads: 0,
    totalHandles,
    areas: [...areas].toSorted(),
  };
};

const legacyMigratedKey = (namespace: string) => `legacy_migrated:${namespace}`;

const declaredMigrationTables = (
  migrations: ReadonlyArray<AreaMigration>,
): ReadonlyArray<string> => {
  const names = new Set<string>();
  const pattern =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/gi;
  for (const migration of migrations) {
    for (const match of migration.sql.matchAll(pattern)) {
      const tableName = (match[1] ?? match[2] ?? "").trim();
      if (tableName.length > 0 && tableName !== "area_meta" && !tableName.startsWith("sqlite_")) {
        names.add(tableName);
      }
    }
  }
  return [...names];
};

class AreaDatabaseMigrationError extends Schema.TaggedError<AreaDatabaseMigrationError>()(
  "AreaDatabaseMigrationError",
  {
    message: Schema.String,
  },
) {}

const quoteSqlId = (id: string): string => `"${id.replaceAll('"', '""')}"`;

const sqlValuesEqual = (left: unknown, right: unknown): boolean => {
  const a = left === undefined ? null : left;
  const b = right === undefined ? null : right;
  if (a === b) return true;
  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    if (a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
  return false;
};

const rowsMatchOnColumns = (
  legacyRow: Readonly<Record<string, unknown>>,
  targetRow: Readonly<Record<string, unknown>>,
  columns: ReadonlyArray<string>,
): boolean => columns.every((col) => sqlValuesEqual(legacyRow[col], targetRow[col]));

const migrateLegacyNamespaceDatabase = Effect.fn("migrateLegacyNamespaceDatabase")(function* (
  sql: SqlClient.SqlClient,
  resolvedTargetPath: string,
  migrations: ReadonlyArray<AreaMigration>,
  namespace: string,
) {
  if (pathBasename(resolvedTargetPath) !== KEYSTONE_DATABASE_FILE) return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const legacyPath = path.join(path.dirname(resolvedTargetPath), `${namespace}.sqlite`);
  if (legacyPath === resolvedTargetPath) return;

  const markerKey = legacyMigratedKey(namespace);
  const markerRows = yield* sql<{ value: string }>`
    SELECT value FROM area_meta WHERE key = ${markerKey}
  `;
  if (markerRows[0]?.value === "done") return;

  const legacyExists = yield* fs.exists(legacyPath);
  if (!legacyExists) {
    yield* sql`
      INSERT INTO area_meta (key, value) VALUES (${markerKey}, 'done')
      ON CONFLICT(key) DO NOTHING
    `;
    return;
  }

  const ownedTables = declaredMigrationTables(migrations);
  const legacyDb = new NodeSqlite.DatabaseSync(legacyPath, { readOnly: true });
  try {
    const legacyTableSet = new Set(
      (
        legacyDb
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .all() as unknown as ReadonlyArray<{ name: string }>
      ).map((r) => r.name),
    );

    const tablesToMigrate = ownedTables.filter((name) => legacyTableSet.has(name));

    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const table of tablesToMigrate) {
          const quotedTable = quoteSqlId(table);
          const legacyCols = (
            legacyDb
              .prepare(`PRAGMA table_info(${quotedTable})`)
              .all() as unknown as ReadonlyArray<{
              name: string;
            }>
          ).map((c) => c.name);
          const targetColInfos = yield* sql<{ name: string; pk: number }>`
            SELECT name, pk FROM pragma_table_info(${table})
          `;
          const targetSet = new Set(targetColInfos.map((c) => c.name));
          const commonCols = legacyCols.filter((c) => targetSet.has(c));
          if (commonCols.length === 0) {
            const countRow = legacyDb
              .prepare(`SELECT COUNT(*) AS count FROM ${quotedTable}`)
              .get() as { readonly count?: number } | undefined;
            const legacyRowCount = countRow?.count ?? 0;
            if (legacyRowCount > 0) {
              return yield* new AreaDatabaseMigrationError({
                message: `Legacy migration refused for ${namespace}.${table}: table has ${legacyRowCount} row(s) but shares zero columns with target schema.`,
              });
            }
            continue;
          }

          const pkCols = targetColInfos
            .filter((c) => c.pk > 0)
            .toSorted((a, b) => a.pk - b.pk)
            .map((c) => c.name);
          const hasCommonPk = pkCols.length > 0 && pkCols.every((col) => commonCols.includes(col));

          const colList = commonCols.map(quoteSqlId).join(", ");
          const selectSql = `SELECT ${colList} FROM ${quotedTable}`;
          const rows = legacyDb.prepare(selectSql).all() as ReadonlyArray<
            Record<string, NodeSqlite.SQLInputValue>
          >;
          if (rows.length === 0) continue;

          const placeholders = commonCols.map(() => "?").join(", ");
          const insertSql = `INSERT INTO ${quotedTable} (${colList}) VALUES (${placeholders})`;

          if (hasCommonPk) {
            const pkWhere = pkCols.map((col) => `${quoteSqlId(col)} IS ?`).join(" AND ");
            const lookupSql = `SELECT ${colList} FROM ${quotedTable} WHERE ${pkWhere}`;
            for (const row of rows) {
              const pkParams = pkCols.map((col) => row[col] ?? null);
              const existing = yield* sql.unsafe<Record<string, unknown>>(lookupSql, pkParams);
              if (existing.length > 0) {
                if (!rowsMatchOnColumns(row, existing[0]!, commonCols)) {
                  const pkSummary = pkCols
                    .map((col) => `${col}=${String(row[col] ?? "null")}`)
                    .join(", ");
                  return yield* new AreaDatabaseMigrationError({
                    message: `Legacy migration conflict in ${namespace}.${table} for primary key (${pkSummary}): destination row differs from legacy row.`,
                  });
                }
                continue;
              }
              const params = commonCols.map((c) => row[c] ?? null);
              yield* sql.unsafe(insertSql, params);
            }

            // Verify every migrated legacy primary key exists in destination with matching content.
            for (const row of rows) {
              const pkParams = pkCols.map((col) => row[col] ?? null);
              const verified = yield* sql.unsafe<Record<string, unknown>>(lookupSql, pkParams);
              if (verified.length !== 1 || !rowsMatchOnColumns(row, verified[0]!, commonCols)) {
                const pkSummary = pkCols
                  .map((col) => `${col}=${String(row[col] ?? "null")}`)
                  .join(", ");
                return yield* new AreaDatabaseMigrationError({
                  message: `Legacy migration verification failed in ${namespace}.${table} for primary key (${pkSummary}).`,
                });
              }
            }
          } else {
            const exactWhere = commonCols.map((col) => `${quoteSqlId(col)} IS ?`).join(" AND ");
            const exactLookupSql = `SELECT 1 AS hit FROM ${quotedTable} WHERE ${exactWhere} LIMIT 1`;
            for (const row of rows) {
              const params = commonCols.map((c) => row[c] ?? null);
              const existing = yield* sql.unsafe<{ hit: number }>(exactLookupSql, params);
              if (existing.length > 0) continue;
              yield* sql.unsafe(insertSql, params);
            }
            for (const row of rows) {
              const params = commonCols.map((c) => row[c] ?? null);
              const verified = yield* sql.unsafe<{ hit: number }>(exactLookupSql, params);
              if (verified.length === 0) {
                return yield* new AreaDatabaseMigrationError({
                  message: `Legacy migration verification failed for ${namespace}.${table}: row missing after insert.`,
                });
              }
            }
          }
        }

        if (namespace === "keystone" && tablesToMigrate.includes("keystone_action_receipts")) {
          const checkpointExists = yield* sql<{ count: number }>`
            SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'keystone_receipt_checkpoint'
          `;
          if ((checkpointExists[0]?.count ?? 0) > 0) {
            const headRows = yield* sql<{
              sequence: number;
              hash: string;
              timestamp: string;
            }>`
              SELECT sequence, hash, timestamp FROM keystone_action_receipts ORDER BY sequence DESC LIMIT 1
            `;
            const head = headRows[0];
            if (head !== undefined) {
              const existingCp = yield* sql<{ last_sequence: number; head_hash: string }>`
                SELECT last_sequence, head_hash FROM keystone_receipt_checkpoint WHERE id = 'head'
              `;
              if (existingCp[0] === undefined) {
                yield* sql`
                  INSERT INTO keystone_receipt_checkpoint (id, last_sequence, head_hash, updated_at)
                  VALUES ('head', ${head.sequence}, ${head.hash}, ${head.timestamp})
                `;
              } else if (
                existingCp[0].last_sequence !== head.sequence ||
                existingCp[0].head_hash !== head.hash
              ) {
                return yield* new AreaDatabaseMigrationError({
                  message: `Legacy migration conflict in keystone.keystone_receipt_checkpoint: existing checkpoint (${existingCp[0].last_sequence}, ${existingCp[0].head_hash}) disagrees with migrated head (${head.sequence}, ${head.hash}).`,
                });
              }
            }
          }
        }

        yield* sql`
          INSERT INTO area_meta (key, value) VALUES (${markerKey}, 'done')
          ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `;
      }),
    );
  } finally {
    legacyDb.close();
  }
});

const pathBasename = (filePath: string): string => {
  const normalized = filePath.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? normalized : normalized.slice(idx + 1);
};

/**
 * Opens an in-process SQLite connection (`:memory:` stays isolated per call; on-disk paths share
 * one ref-counted `SqlClient` with zero worker threads) and applies the area's migrations.
 */
export const openAreaSql = Effect.fn("openAreaSql")(function* (
  filename: string,
  migrations: ReadonlyArray<AreaMigration>,
  namespace?: string,
) {
  if (filename === ":memory:") {
    const context = yield* Layer.build(
      NodeSqliteClient.layer({
        filename,
        writerWorker: false,
        readerWorker: false,
      }),
    );
    const sql = Context.get(context, SqlClient.SqlClient);
    yield* applyAreaMigrations(sql, migrations, namespace);
    return sql;
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = path.resolve(filename);
  const callerScope = yield* Effect.scope;

  return yield* poolLock.withPermits(1)(
    Effect.gen(function* () {
      let entry = sharedDatabases.get(resolved);
      if (entry === undefined) {
        yield* fs.makeDirectory(path.dirname(resolved), { recursive: true });
        const closeScope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          NodeSqliteClient.layer({
            filename: resolved,
            writerWorker: false,
            readerWorker: false,
          }),
          closeScope,
        );
        const sql = Context.get(context, SqlClient.SqlClient);
        yield* sql.unsafe("PRAGMA busy_timeout = 5000");
        yield* sql.unsafe("PRAGMA journal_mode = WAL");
        yield* sql.unsafe("PRAGMA synchronous = NORMAL");
        entry = {
          sql,
          closeScope,
          areas: new Set<string>(),
          refs: 0,
        };
        sharedDatabases.set(resolved, entry);
      }

      entry.refs += 1;
      if (namespace !== undefined) entry.areas.add(namespace);
      const retained = entry;

      yield* Scope.addFinalizer(
        callerScope,
        poolLock.withPermits(1)(
          Effect.gen(function* () {
            retained.refs -= 1;
            if (retained.refs <= 0) {
              sharedDatabases.delete(resolved);
              yield* Scope.close(retained.closeScope, Exit.void);
            }
          }),
        ),
      );

      yield* applyAreaMigrations(retained.sql, migrations, namespace);
      if (namespace !== undefined) {
        yield* migrateLegacyNamespaceDatabase(retained.sql, resolved, migrations, namespace);
      }
      return retained.sql;
    }),
  );
});
