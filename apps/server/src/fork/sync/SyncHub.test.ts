import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { SyncOp } from "@t3tools/contracts";

import { openAreaSql } from "../areaDatabase.ts";
import { SYNC_HUB_MIGRATIONS, makeSyncHub } from "./SyncHub.ts";

const op = (input: {
  readonly recordId: string;
  readonly field: string;
  readonly value: unknown;
  readonly hlc: string;
  readonly machine: "pc" | "mac" | "lewis";
  readonly deleted?: boolean;
}): SyncOp =>
  ({
    kind: "space",
    recordId: input.recordId,
    field: input.field,
    value: input.value,
    deleted: input.deleted ?? false,
    hlc: input.hlc,
    machine: input.machine,
  }) as SyncOp;

const withHub = <A, E>(run: (hub: ReturnType<typeof makeSyncHub>) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const sql = yield* openAreaSql(path.join(dir, "sync.sqlite"), SYNC_HUB_MIGRATIONS);
    return yield* run(makeSyncHub(sql));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("accepts a newer op and drops an older one for the same field", () =>
  withHub((hub) =>
    Effect.gen(function* () {
      const first = yield* hub.push({
        ops: [
          op({
            recordId: "s1",
            field: "name",
            value: "Work",
            hlc: "1000-000000-pc",
            machine: "pc",
          }),
        ],
      });
      expect(first.accepted).toBe(1);
      const older = yield* hub.push({
        ops: [
          op({
            recordId: "s1",
            field: "name",
            value: "Old",
            hlc: "0999-000000-mac",
            machine: "mac",
          }),
        ],
      });
      expect(older.accepted).toBe(0);
      expect(older.superseded).toBe(1);
      const pulled = yield* hub.pull({ since: null, limit: 100 });
      expect(pulled.ops.map((entry) => entry.value)).toEqual(["Work"]);
    }),
  ),
);

it.effect("keeps per-field edits from two machines and replays them in arrival order", () =>
  withHub((hub) =>
    Effect.gen(function* () {
      yield* hub.push({
        ops: [
          op({
            recordId: "s1",
            field: "name",
            value: "Clients",
            hlc: "2000-000000-pc",
            machine: "pc",
          }),
        ],
      });
      yield* hub.push({
        ops: [
          op({
            recordId: "s1",
            field: "icon",
            value: "briefcase",
            hlc: "2001-000000-mac",
            machine: "mac",
          }),
        ],
      });
      const pulled = yield* hub.pull({ since: null, limit: 100 });
      expect(pulled.ops.map((entry) => entry.field)).toEqual(["name", "icon"]);
      expect(pulled.cursor).not.toBeNull();
    }),
  ),
);

it.effect("resumes from a cursor and reports nothing new twice", () =>
  withHub((hub) =>
    Effect.gen(function* () {
      yield* hub.push({
        ops: [
          op({
            recordId: "s1",
            field: "name",
            value: "Work",
            hlc: "1000-000000-pc",
            machine: "pc",
          }),
        ],
      });
      const first = yield* hub.pull({ since: null, limit: 100 });
      expect(first.ops).toHaveLength(1);
      const second = yield* hub.pull({ since: first.cursor, limit: 100 });
      expect(second.ops).toHaveLength(0);
      expect(second.cursor).toBe(first.cursor);
    }),
  ),
);

it.effect("carries a tombstone and refuses a write older than it", () =>
  withHub((hub) =>
    Effect.gen(function* () {
      yield* hub.push({
        ops: [
          op({
            recordId: "s1",
            field: "name",
            value: "Work",
            hlc: "1000-000000-pc",
            machine: "pc",
          }),
        ],
      });
      yield* hub.push({
        ops: [
          op({
            recordId: "s1",
            field: "name",
            value: null,
            hlc: "2000-000000-pc",
            machine: "pc",
            deleted: true,
          }),
        ],
      });
      const stale = yield* hub.push({
        ops: [
          op({
            recordId: "s1",
            field: "name",
            value: "Back",
            hlc: "1500-000000-mac",
            machine: "mac",
          }),
        ],
      });
      expect(stale.accepted).toBe(0);
      const pulled = yield* hub.pull({ since: null, limit: 100 });
      expect(pulled.ops.at(-1)?.deleted).toBe(true);
    }),
  ),
);
