/**
 * `human.sqlite`: asks and their answers, where Will was, the answers he wants repeated, and the
 * co-browsing grants. One file per lane, no shared migration file.
 */
import type { CoBrowseGrant, HumanAnswer, HumanAsk } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { openAreaSql, type AreaMigration } from "../areaDatabase.ts";
import type { PresenceEntry } from "./routing.ts";

const MIGRATIONS: ReadonlyArray<AreaMigration> = [
  {
    version: 1,
    sql: `
      CREATE TABLE asks (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        asked_at TEXT NOT NULL,
        run_id TEXT,
        thread_id TEXT,
        device TEXT
      );
      CREATE TABLE answers (
        ask_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        answered_at TEXT NOT NULL
      );
      CREATE TABLE presence (
        device TEXT PRIMARY KEY,
        last_input_at TEXT NOT NULL
      );
      CREATE TABLE preferences (
        scope TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE grants (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
];

export type AskStatus = "pending" | "answered" | "timed_out" | "stopped";

export interface StoredAsk {
  readonly ask: HumanAsk;
  readonly status: AskStatus;
  /** The T3 thread the asking agent runs in, when it runs in one. */
  readonly threadId: string | null;
  readonly runId: string | null;
  /** The device the ask was routed to when it was created. */
  readonly device: string | null;
}

export interface StoredPreference {
  readonly scope: string;
  readonly kind: string;
  readonly value: unknown;
  readonly updatedAt: string;
}

export interface StoredGrant {
  readonly grant: CoBrowseGrant;
  readonly createdAt: string;
  /** The session that created the grant. Only that owner lists it or revokes it. */
  readonly ownerSessionId: string | null;
  /** The subject of the creating session, kept so a later owner check can read it. */
  readonly ownerSubject: string | null;
  /** The hash of the one-time secret the guest shows to open a session. */
  readonly secretHash: string | null;
}

/** What a grant row holds. A row written before the owner fields still reads. */
interface GrantPayload {
  readonly grant: CoBrowseGrant;
  readonly ownerSessionId?: string | null;
  readonly ownerSubject?: string | null;
  readonly secretHash?: string | null;
}

const encode = (value: unknown): string => JSON.stringify(value);
const decode = <A>(text: string): A => JSON.parse(text) as A;

const decodeGrant = (text: string): StoredGrant => {
  const payload = decode<GrantPayload>(text);
  return {
    grant: payload.grant,
    createdAt: "",
    ownerSessionId: payload.ownerSessionId ?? null,
    ownerSubject: payload.ownerSubject ?? null,
    secretHash: payload.secretHash ?? null,
  };
};

export const openHumanStore = Effect.fn("human.openStore")(function* (filename: string) {
  const sql = yield* openAreaSql(filename, MIGRATIONS, "human");

  const saveAsk = Effect.fn("human.saveAsk")(function* (stored: StoredAsk) {
    yield* sql`
      INSERT INTO asks (id, payload, status, asked_at, run_id, thread_id, device)
      VALUES (
        ${stored.ask.id},
        ${encode(stored.ask)},
        ${stored.status},
        ${stored.ask.askedAt},
        ${stored.runId},
        ${stored.threadId},
        ${stored.device}
      )
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, status = excluded.status
    `;
  });

  const ask = Effect.fn("human.ask")(function* (id: string) {
    const rows = yield* sql<{
      payload: string;
      status: string;
      thread_id: string | null;
      run_id: string | null;
      device: string | null;
    }>`SELECT payload, status, thread_id, run_id, device FROM asks WHERE id = ${id}`;
    const row = rows[0];
    if (row === undefined) return null;
    return {
      ask: decode<HumanAsk>(row.payload),
      status: row.status as AskStatus,
      threadId: row.thread_id,
      runId: row.run_id,
      device: row.device,
    } satisfies StoredAsk;
  });

  const asks = Effect.fn("human.asks")(function* (statuses: ReadonlyArray<AskStatus>) {
    if (statuses.length === 0) return [];
    const rows = yield* sql<{
      payload: string;
      status: string;
      thread_id: string | null;
      run_id: string | null;
      device: string | null;
    }>`SELECT payload, status, thread_id, run_id, device FROM asks ORDER BY asked_at ASC`;
    return rows
      .filter((row) => statuses.includes(row.status as AskStatus))
      .map((row): StoredAsk => ({
        ask: decode<HumanAsk>(row.payload),
        status: row.status as AskStatus,
        threadId: row.thread_id,
        runId: row.run_id,
        device: row.device,
      }));
  });

  const setStatus = Effect.fn("human.setStatus")(function* (
    id: string,
    status: AskStatus,
    answer: HumanAnswer | null,
  ) {
    if (answer !== null) {
      yield* sql`
        INSERT INTO answers (ask_id, payload, answered_at)
        VALUES (${id}, ${encode(answer)}, ${answer.answeredAt})
        ON CONFLICT(ask_id) DO UPDATE SET payload = excluded.payload, answered_at = excluded.answered_at
      `;
    }
    yield* sql`UPDATE asks SET status = ${status} WHERE id = ${id}`;
  });

  const answer = Effect.fn("human.answer")(function* (id: string) {
    const rows = yield* sql<{ payload: string }>`SELECT payload FROM answers WHERE ask_id = ${id}`;
    const row = rows[0];
    return row === undefined ? null : decode<HumanAnswer>(row.payload);
  });

  /** The settled asks with the answer each one carries, newest first. */
  const receipts = Effect.fn("human.receipts")(function* (limit = 50) {
    const rows = yield* sql<{
      payload: string;
      status: string;
      answered_at: string | null;
      answer_payload: string | null;
    }>`
      SELECT asks.payload, asks.status, answers.answered_at, answers.payload AS answer_payload
      FROM asks
      LEFT JOIN answers ON answers.ask_id = asks.id
      WHERE asks.status IN ('answered', 'timed_out', 'stopped')
      ORDER BY COALESCE(answers.answered_at, asks.asked_at) DESC
      LIMIT ${limit}
    `;
    return rows.map((row) => ({
      ask: decode<HumanAsk>(row.payload),
      status: row.status as AskStatus,
      answeredAt: row.answered_at,
      answer: row.answer_payload === null ? null : decode<HumanAnswer>(row.answer_payload),
    }));
  });

  const notePresence = Effect.fn("human.notePresence")(function* (
    device: PresenceEntry["device"],
    at: string,
  ) {
    yield* sql`
      INSERT INTO presence (device, last_input_at) VALUES (${device}, ${at})
      ON CONFLICT(device) DO UPDATE SET last_input_at = excluded.last_input_at
    `;
  });

  const presence = Effect.fn("human.presence")(function* () {
    const rows = yield* sql<{ device: string; last_input_at: string }>`
      SELECT device, last_input_at FROM presence
    `;
    return rows.map((row): PresenceEntry => ({
      device: row.device as PresenceEntry["device"],
      lastInputAt: Date.parse(row.last_input_at),
    }));
  });

  const putPreference = Effect.fn("human.putPreference")(function* (
    scope: string,
    kind: string,
    value: unknown,
    updatedAt: string,
  ) {
    yield* sql`
      INSERT INTO preferences (scope, kind, value_json, updated_at)
      VALUES (${scope}, ${kind}, ${encode(value)}, ${updatedAt})
      ON CONFLICT(scope) DO UPDATE SET
        kind = excluded.kind, value_json = excluded.value_json, updated_at = excluded.updated_at
    `;
  });

  const preference = Effect.fn("human.preference")(function* (scope: string) {
    const rows = yield* sql<{
      kind: string;
      value_json: string;
      updated_at: string;
    }>`SELECT kind, value_json, updated_at FROM preferences WHERE scope = ${scope}`;
    const row = rows[0];
    if (row === undefined) return null;
    return {
      scope,
      kind: row.kind,
      value: decode<unknown>(row.value_json),
      updatedAt: row.updated_at,
    } satisfies StoredPreference;
  });

  const preferences = Effect.fn("human.preferences")(function* () {
    const rows = yield* sql<{
      scope: string;
      kind: string;
      value_json: string;
      updated_at: string;
    }>`SELECT scope, kind, value_json, updated_at FROM preferences`;
    return rows.map((row): StoredPreference => ({
      scope: row.scope,
      kind: row.kind,
      value: decode<unknown>(row.value_json),
      updatedAt: row.updated_at,
    }));
  });

  const saveGrant = Effect.fn("human.saveGrant")(function* (stored: StoredGrant) {
    const payload: GrantPayload = {
      grant: stored.grant,
      ownerSessionId: stored.ownerSessionId,
      ownerSubject: stored.ownerSubject,
      secretHash: stored.secretHash,
    };
    yield* sql`
      INSERT INTO grants (id, payload, created_at, revoked_at)
      VALUES (${stored.grant.id}, ${encode(payload)}, ${stored.createdAt}, ${stored.grant.revokedAt})
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, revoked_at = excluded.revoked_at
    `;
  });

  const grant = Effect.fn("human.grant")(function* (id: string) {
    const rows = yield* sql<{
      payload: string;
      created_at: string;
    }>`SELECT payload, created_at FROM grants WHERE id = ${id}`;
    const row = rows[0];
    if (row === undefined) return null;
    const payload = decodeGrant(row.payload);
    return {
      grant: payload.grant,
      createdAt: row.created_at,
      ownerSessionId: payload.ownerSessionId,
      ownerSubject: payload.ownerSubject,
      secretHash: payload.secretHash,
    } satisfies StoredGrant;
  });

  const grants = Effect.fn("human.grants")(function* () {
    const rows = yield* sql<{
      payload: string;
      created_at: string;
    }>`SELECT payload, created_at FROM grants ORDER BY created_at DESC`;
    return rows.map((row): StoredGrant => {
      const payload = decodeGrant(row.payload);
      return {
        grant: payload.grant,
        createdAt: row.created_at,
        ownerSessionId: payload.ownerSessionId,
        ownerSubject: payload.ownerSubject,
        secretHash: payload.secretHash,
      };
    });
  });

  const setting = Effect.fn("human.setting")(function* (key: string) {
    const rows = yield* sql<{ value: string }>`SELECT value FROM settings WHERE key = ${key}`;
    return rows[0]?.value ?? null;
  });

  const putSetting = Effect.fn("human.putSetting")(function* (key: string, value: string) {
    yield* sql`
      INSERT INTO settings (key, value) VALUES (${key}, ${value})
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `;
  });

  return {
    saveAsk,
    ask,
    asks,
    setStatus,
    answer,
    receipts,
    notePresence,
    presence,
    putPreference,
    preference,
    preferences,
    saveGrant,
    grant,
    grants,
    setting,
    putSetting,
    sql,
  };
});

export type HumanStore = Effect.Success<ReturnType<typeof openHumanStore>>;
