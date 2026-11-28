/**
 * `perception.sqlite`: page-map cache keyed by URL pattern + structure hash, and durable event
 * subscriptions so a restart restores what's being watched (live waiters are in memory only).
 */
import * as Effect from "effect/Effect";

import type { EventDelivery, EventSource, EventSubscription, PageMap } from "@t3tools/contracts";

import { openAreaSql, type AreaMigration } from "../areaDatabase.ts";

const MIGRATIONS: ReadonlyArray<AreaMigration> = [
  {
    version: 1,
    sql: `
      CREATE TABLE page_maps (
        path_template TEXT NOT NULL,
        structure_hash TEXT NOT NULL,
        map_json TEXT NOT NULL,
        built_at TEXT NOT NULL,
        PRIMARY KEY (path_template, structure_hash)
      );
      CREATE TABLE subscriptions (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        source_json TEXT NOT NULL,
        deliver TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    sql: `ALTER TABLE subscriptions ADD COLUMN holder_thread_id TEXT NOT NULL DEFAULT ''`,
  },
  { version: 3, sql: `DELETE FROM page_maps` },
];

const decodeMap = (text: string): PageMap => JSON.parse(text) as PageMap;
const encodeMap = (map: PageMap): string => JSON.stringify(map);
const decodeSource = (text: string): EventSource => JSON.parse(text) as EventSource;
const encodeSource = (source: EventSource): string => JSON.stringify(source);

export const openPerceptionStore = Effect.fn("perception.openStore")(function* (filename: string) {
  const sql = yield* openAreaSql(filename, MIGRATIONS, "perception");

  const getMap = Effect.fn("perception.getMap")(function* (
    pathTemplate: string,
    structureHash: string,
  ) {
    const rows = yield* sql<{ map_json: string }>`
      SELECT map_json FROM page_maps WHERE path_template = ${pathTemplate} AND structure_hash = ${structureHash}
    `;
    return rows[0] === undefined ? null : decodeMap(rows[0].map_json);
  });

  const putMap = Effect.fn("perception.putMap")(function* (map: PageMap) {
    yield* sql`
      INSERT INTO page_maps (path_template, structure_hash, map_json, built_at)
      VALUES (${map.pathTemplate}, ${map.structureHash}, ${encodeMap(map)}, ${map.builtAt})
      ON CONFLICT(path_template, structure_hash) DO UPDATE SET map_json = excluded.map_json, built_at = excluded.built_at
    `;
  });

  const listSubscriptions = Effect.fn("perception.listSubscriptions")(function* () {
    const rows = yield* sql<{
      id: string;
      owner: string;
      source_json: string;
      deliver: string;
      created_at: string;
      holder_thread_id: string;
    }>`SELECT * FROM subscriptions`;
    return rows.map((row) => ({
      subscription: {
        id: row.id as EventSubscription["id"],
        owner: row.owner as EventSubscription["owner"],
        source: decodeSource(row.source_json),
        deliver: row.deliver as EventDelivery,
        createdAt: row.created_at as EventSubscription["createdAt"],
      } satisfies EventSubscription,
      holderThreadId: row.holder_thread_id,
    }));
  });

  const saveSubscription = Effect.fn("perception.saveSubscription")(function* (
    subscription: EventSubscription,
    holderThreadId: string,
  ) {
    yield* sql`
      INSERT INTO subscriptions (id, owner, source_json, deliver, created_at, holder_thread_id)
      VALUES (${subscription.id}, ${subscription.owner}, ${encodeSource(subscription.source)}, ${subscription.deliver}, ${subscription.createdAt}, ${holderThreadId})
      ON CONFLICT(id) DO NOTHING
    `;
  });

  const dropSubscription = Effect.fn("perception.dropSubscription")(function* (id: string) {
    yield* sql`DELETE FROM subscriptions WHERE id = ${id}`;
  });

  return { getMap, putMap, listSubscriptions, saveSubscription, dropSubscription, sql };
});

export type PerceptionStore = Effect.Success<ReturnType<typeof openPerceptionStore>>;
