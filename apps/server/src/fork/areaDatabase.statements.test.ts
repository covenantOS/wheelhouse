import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { openAreaSql, splitSqlStatements } from "./areaDatabase.ts";

const TRICKY = `
  -- a comment; with a semicolon
  CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL DEFAULT 'a;b');
  /* block; comment */
  CREATE TABLE log (id INTEGER PRIMARY KEY, line TEXT NOT NULL);
  INSERT INTO notes (id, body) VALUES ('seed', 'it''s; fine');
  CREATE TRIGGER notes_log AFTER INSERT ON notes BEGIN
    INSERT INTO log (line) VALUES ('added; ' || new.id);
    INSERT INTO log (line) VALUES ('second');
  END;
  CREATE TEMP TRIGGER IF NOT EXISTS t2 AFTER DELETE ON notes BEGIN SELECT 1; END
`;

describe("splitSqlStatements", () => {
  it("keeps semicolons inside literals, comments and trigger bodies", () => {
    const statements = splitSqlStatements(TRICKY);
    expect(statements).toHaveLength(5);
    expect(statements[0]).toContain("DEFAULT 'a;b'");
    expect(statements[2]).toContain("'it''s; fine'");
    expect(statements[3]).toMatch(/^CREATE TRIGGER notes_log[\s\S]*END$/);
    expect(statements[4]).toMatch(/^CREATE TEMP TRIGGER[\s\S]*SELECT 1; END$/);
  });

  it("drops empty and comment-only pieces", () => {
    expect(splitSqlStatements(" ; -- only a comment\n ;; /* x */ ")).toEqual([]);
    expect(splitSqlStatements('SELECT 1;;SELECT [a;b], "c;d", `e;f` FROM t')).toEqual([
      "SELECT 1",
      'SELECT [a;b], "c;d", `e;f` FROM t',
    ]);
  });
});

it.effect("a migration with literals, comments and a trigger opens and runs", () =>
  Effect.gen(function* () {
    const sql = yield* openAreaSql(":memory:", [{ version: 1, sql: TRICKY }]);
    const notes = yield* sql<{ body: string }>`SELECT body FROM notes ORDER BY id`;
    expect(notes).toEqual([{ body: "it's; fine" }]);
    yield* sql`INSERT INTO notes (id) VALUES ('n2')`;
    const log = yield* sql<{ line: string }>`SELECT line FROM log ORDER BY id`;
    expect(log.map((row) => row.line)).toEqual(["added; n2", "second"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
