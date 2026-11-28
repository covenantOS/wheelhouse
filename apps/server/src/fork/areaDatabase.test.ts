import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { KEYSTONE_DATABASE_FILE, openAreaSql } from "./areaDatabase.ts";
import { KEYSTONE_STORE_MIGRATIONS, makeKeystoneStore } from "./keystone/store.ts";

const MIGRATIONS = [
  { version: 1, sql: "CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)" },
  { version: 2, sql: "ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0" },
];

it.effect("applies lane migrations once, in order, and survives a reopen", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const file = path.join(dir, "slp-browser", "runs.sqlite");
    const sql = yield* openAreaSql(file, MIGRATIONS);
    yield* sql`INSERT INTO notes (id, body, pinned) VALUES ('a', 'kept', 1)`;
    const reopened = yield* openAreaSql(file, [
      ...MIGRATIONS,
      { version: 3, sql: "CREATE INDEX notes_pinned ON notes(pinned)" },
    ]);
    const rows = yield* reopened<{ body: string; pinned: number }>`SELECT body, pinned FROM notes`;
    expect(rows).toEqual([{ body: "kept", pinned: 1 }]);
    const version = yield* reopened<{
      value: string;
    }>`SELECT value FROM area_meta WHERE key = 'schema_version'`;
    expect(version[0]?.value).toBe("3");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "transactionally migrates legacy <area>.sqlite rows into shared wheelhouse-keystone.sqlite while preserving backup",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const forkDir = path.join(dir, "slp-browser");
      yield* fs.makeDirectory(forkDir, { recursive: true });

      const legacyPath = path.join(forkDir, "keystone.sqlite");
      const legacyDb = new NodeSqlite.DatabaseSync(legacyPath);
      try {
        legacyDb.exec(`
        CREATE TABLE keystone_policy_rules (
          id TEXT PRIMARY KEY, origin_pattern TEXT NOT NULL, action TEXT NOT NULL,
          mode TEXT NOT NULL, reason TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE keystone_kill_switch (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
        CREATE TABLE keystone_action_receipts (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
          timestamp TEXT NOT NULL, session_id TEXT, agent_id TEXT NOT NULL,
          origin TEXT NOT NULL, action TEXT NOT NULL, tool_name TEXT NOT NULL,
          decision TEXT NOT NULL, reason TEXT NOT NULL, args_redacted TEXT NOT NULL,
          ok INTEGER NOT NULL, error TEXT, prev_hash TEXT NOT NULL, hash TEXT NOT NULL
        );
      `);
        legacyDb
          .prepare(`INSERT INTO keystone_policy_rules VALUES (?, ?, ?, ?, ?, ?)`)
          .run(
            "rule_legacy",
            "crm.example.com",
            "click",
            "allow",
            "Migrated",
            "2026-11-27T20:00:00.000Z",
          );
        legacyDb.prepare(`INSERT INTO keystone_kill_switch VALUES ('state', ?)`).run(
          JSON.stringify({
            globalRevoked: true,
            revokedSessions: [],
            reason: "Legacy kill switch",
            updatedAt: "2026-11-27T20:00:00.000Z",
          }),
        );
      } finally {
        legacyDb.close();
      }

      const sharedPath = path.join(forkDir, KEYSTONE_DATABASE_FILE);
      const sql = yield* openAreaSql(sharedPath, KEYSTONE_STORE_MIGRATIONS, "keystone");
      const store = makeKeystoneStore(sql);

      const rules = (yield* store.listRules()).filter((r) => !r.builtIn);
      expect(rules.map((r) => r.id)).toEqual(["rule_legacy"]);
      const killSwitch = yield* store.getKillSwitch();
      expect(killSwitch.globalRevoked).toBe(true);
      expect(killSwitch.reason).toBe("Legacy kill switch");

      const markers = yield* sql<{ value: string }>`
      SELECT value FROM area_meta WHERE key = 'legacy_migrated:keystone'
    `;
      expect(markers).toEqual([{ value: "done" }]);
      expect(yield* fs.exists(legacyPath)).toBe(true);

      // Reopening does not duplicate migrated rows.
      const sqlAgain = yield* openAreaSql(sharedPath, KEYSTONE_STORE_MIGRATIONS, "keystone");
      const storeAgain = makeKeystoneStore(sqlAgain);
      expect((yield* storeAgain.listRules()).filter((r) => !r.builtIn)).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "fails closed without writing completion marker when legacy <area>.sqlite conflicts with existing destination rows",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const forkDir = path.join(dir, "slp-browser");
      yield* fs.makeDirectory(forkDir, { recursive: true });

      const sharedPath = path.join(forkDir, KEYSTONE_DATABASE_FILE);
      // Pre-populate destination with a conflicting row for rule_conflict (mode='allow') and NO migration marker.
      const preTarget = new NodeSqlite.DatabaseSync(sharedPath);
      try {
        preTarget.exec(`
          CREATE TABLE area_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          INSERT INTO area_meta (key, value) VALUES ('schema_version:keystone', '2');
          CREATE TABLE keystone_policy_rules (
            id TEXT PRIMARY KEY, origin_pattern TEXT NOT NULL, action TEXT NOT NULL,
            mode TEXT NOT NULL, reason TEXT NOT NULL, updated_at TEXT NOT NULL
          );
          CREATE TABLE keystone_kill_switch (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
          CREATE TABLE keystone_action_receipts (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
            timestamp TEXT NOT NULL, session_id TEXT, agent_id TEXT NOT NULL,
            origin TEXT NOT NULL, action TEXT NOT NULL, tool_name TEXT NOT NULL,
            decision TEXT NOT NULL, reason TEXT NOT NULL, args_redacted TEXT NOT NULL,
            ok INTEGER NOT NULL, error TEXT, prev_hash TEXT NOT NULL, hash TEXT NOT NULL
          );
          CREATE TABLE keystone_taught_tools (
            name TEXT PRIMARY KEY, origin TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL
          );
          CREATE TABLE keystone_receipt_checkpoint (
            id TEXT PRIMARY KEY CHECK (id = 'head'), last_sequence INTEGER NOT NULL,
            head_hash TEXT NOT NULL, updated_at TEXT NOT NULL
          );
          CREATE TABLE keystone_pending_approvals (
            id TEXT PRIMARY KEY, session_id TEXT, agent_id TEXT NOT NULL, origin TEXT NOT NULL,
            action TEXT NOT NULL, summary TEXT NOT NULL, target_label TEXT, target TEXT,
            operation_hash TEXT, amount_label TEXT, created_at TEXT NOT NULL
          );
          CREATE TABLE keystone_approval_tokens (
            token TEXT PRIMARY KEY, origin TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL,
            operation_hash TEXT NOT NULL, session_id TEXT, expires_at_ms INTEGER NOT NULL
          );
        `);
        preTarget
          .prepare(`INSERT INTO keystone_policy_rules VALUES (?, ?, ?, ?, ?, ?)`)
          .run(
            "rule_conflict",
            "billing.example.com",
            "*",
            "allow",
            "Destination allow",
            "2026-11-27T21:00:00.000Z",
          );
      } finally {
        preTarget.close();
      }

      // Create legacy DB containing the same PK with a conflicting mode='deny'.
      const legacyPath = path.join(forkDir, "keystone.sqlite");
      const legacyDb = new NodeSqlite.DatabaseSync(legacyPath);
      try {
        legacyDb.exec(`
          CREATE TABLE keystone_policy_rules (
            id TEXT PRIMARY KEY, origin_pattern TEXT NOT NULL, action TEXT NOT NULL,
            mode TEXT NOT NULL, reason TEXT NOT NULL, updated_at TEXT NOT NULL
          );
        `);
        legacyDb
          .prepare(`INSERT INTO keystone_policy_rules VALUES (?, ?, ?, ?, ?, ?)`)
          .run(
            "rule_conflict",
            "billing.example.com",
            "*",
            "deny",
            "Legacy deny",
            "2026-11-27T20:00:00.000Z",
          );
      } finally {
        legacyDb.close();
      }

      // Opening shared DB must fail closed rather than silently dropping legacy's conflicting row.
      const error = yield* Effect.scoped(
        openAreaSql(sharedPath, KEYSTONE_STORE_MIGRATIONS, "keystone"),
      ).pipe(Effect.flip);
      expect(String(error)).toContain("Legacy migration conflict");

      // Completion marker must NOT be written when migration fails.
      const verifyTarget = new NodeSqlite.DatabaseSync(sharedPath, { readOnly: true });
      try {
        const marker = verifyTarget
          .prepare("SELECT value FROM area_meta WHERE key = 'legacy_migrated:keystone'")
          .get() as { value?: string } | undefined;
        expect(marker).toBeUndefined();
      } finally {
        verifyTarget.close();
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "fails closed without writing completion marker when a populated legacy table shares zero columns",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const forkDir = path.join(dir, "slp-browser");
      yield* fs.makeDirectory(forkDir, { recursive: true });
      const sharedPath = path.join(forkDir, KEYSTONE_DATABASE_FILE);
      const legacyPath = path.join(forkDir, "keystone.sqlite");

      const legacyDb = new NodeSqlite.DatabaseSync(legacyPath);
      try {
        legacyDb.exec(`
          CREATE TABLE keystone_policy_rules (
            legacy_rule_key TEXT PRIMARY KEY,
            legacy_payload TEXT NOT NULL
          );
        `);
        legacyDb
          .prepare("INSERT INTO keystone_policy_rules VALUES (?, ?)")
          .run("old-1", '{"mode":"deny"}');
      } finally {
        legacyDb.close();
      }

      const error = yield* Effect.scoped(
        openAreaSql(sharedPath, KEYSTONE_STORE_MIGRATIONS, "keystone"),
      ).pipe(Effect.flip);
      expect(String(error)).toContain("shares zero columns");

      const verifyTarget = new NodeSqlite.DatabaseSync(sharedPath, { readOnly: true });
      try {
        const marker = verifyTarget
          .prepare("SELECT value FROM area_meta WHERE key = 'legacy_migrated:keystone'")
          .get() as { value?: string } | undefined;
        expect(marker).toBeUndefined();
      } finally {
        verifyTarget.close();
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
