import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  syncOpWins,
  type SyncOp,
  type SyncPullRequest,
  type SyncPullResult,
  type SyncPushRequest,
  type SyncRecordKind,
  type WheelhouseMachine,
} from "@t3tools/contracts";

import { SlpBrowserStore, openForTest } from "../browser/store/BrowserStore.ts";
import { SyncEngine, type SyncTransport } from "./SyncEngine.ts";
import { SyncLog } from "./SyncLog.ts";
import { makeStoreSyncTarget, type SyncRecord, type SyncTarget } from "./StoreSyncTarget.ts";

/** The hub's rule, in memory: an op that loses to the current winner is dropped. */
class MemoryHub {
  private readonly ops: SyncOp[] = [];

  transport(): SyncTransport {
    return {
      push: (request: SyncPushRequest) =>
        Effect.sync(() => {
          let accepted = 0;
          let superseded = 0;
          for (const op of request.ops) {
            const current = this.ops.find(
              (candidate) =>
                candidate.kind === op.kind &&
                candidate.recordId === op.recordId &&
                candidate.field === op.field,
            );
            if (!syncOpWins(op, current)) {
              superseded += 1;
              continue;
            }
            this.ops.push(op);
            accepted += 1;
          }
          return { accepted, superseded, cursor: `seq:${String(this.ops.length)}` };
        }),
      pull: (request: SyncPullRequest) =>
        Effect.sync(() => {
          const since = request.since === null ? 0 : Number(request.since.slice(4));
          const page = this.ops.slice(since, since + request.limit);
          return {
            ops: page,
            cursor: `seq:${String(since + page.length)}`,
            more: since + page.length < this.ops.length,
          } satisfies SyncPullResult;
        }),
    };
  }
}

/** A target that keeps records in a map, so the merge logic is tested without Electron. */
class MapTarget implements SyncTarget {
  readonly records = new Map<string, SyncRecord>();

  applyRecord(record: SyncRecord): Effect.Effect<void> {
    return Effect.sync(() => {
      this.records.set(`${record.kind}\u0000${record.recordId}`, record);
    });
  }

  field(kind: SyncRecordKind, recordId: string, field: string): unknown {
    return this.records.get(`${kind}\u0000${recordId}`)?.fields[field];
  }

  isDeleted(kind: SyncRecordKind, recordId: string): boolean {
    return this.records.get(`${kind}\u0000${recordId}`)?.deleted ?? false;
  }
}

const makeEngine = (machine: WheelhouseMachine, hub: MemoryHub, now: () => number) => {
  const log = new SyncLog(new NodeSqlite.DatabaseSync(":memory:"));
  const target = new MapTarget();
  const engine = new SyncEngine({ machine, log, target, transport: hub.transport(), now });
  return { engine, target, log };
};

describe("sync convergence", () => {
  it("converges two machines after concurrent edits to the same field", () => {
    const hub = new MemoryHub();
    let clock = 1_000;
    const now = () => clock;
    const pc = makeEngine("pc", hub, now);
    const mac = makeEngine("mac", hub, now);

    // Both machines start from the same space name.
    pc.engine
      .recordAndApply({ kind: "space", recordId: "space-1", field: "name", value: "Work" })
      .pipe(Effect.runSync);
    pc.engine.push().pipe(Effect.runSync);
    mac.engine.pull().pipe(Effect.runSync);
    assert.strictEqual(mac.target.field("space", "space-1", "name"), "Work");

    // Concurrent edits neither machine has seen: the later stamp wins on both.
    clock = 2_000;
    pc.engine
      .recordAndApply({ kind: "space", recordId: "space-1", field: "name", value: "Clients" })
      .pipe(Effect.runSync);
    clock = 2_001;
    mac.engine
      .recordAndApply({ kind: "space", recordId: "space-1", field: "name", value: "Personal" })
      .pipe(Effect.runSync);

    pc.engine.syncNow().pipe(Effect.runSync);
    mac.engine.syncNow().pipe(Effect.runSync);
    pc.engine.syncNow().pipe(Effect.runSync);

    const pcName = pc.target.field("space", "space-1", "name");
    const macName = mac.target.field("space", "space-1", "name");
    assert.strictEqual(pcName, macName);
    assert.strictEqual(pcName, "Personal");
  });

  it("keeps per-field edits from both machines", () => {
    const hub = new MemoryHub();
    let clock = 1_000;
    const now = () => clock;
    const pc = makeEngine("pc", hub, now);
    const mac = makeEngine("mac", hub, now);

    clock = 2_000;
    pc.engine
      .recordAndApply({ kind: "space", recordId: "s1", field: "name", value: "Work" })
      .pipe(Effect.runSync);
    mac.engine
      .recordAndApply({ kind: "space", recordId: "s1", field: "color", value: "#5865d8" })
      .pipe(Effect.runSync);

    pc.engine.syncNow().pipe(Effect.runSync);
    mac.engine.syncNow().pipe(Effect.runSync);
    pc.engine.syncNow().pipe(Effect.runSync);

    for (const side of [pc, mac]) {
      assert.strictEqual(side.target.field("space", "s1", "name"), "Work");
      assert.strictEqual(side.target.field("space", "s1", "color"), "#5865d8");
    }
  });

  it("propagates a tombstone and refuses a write older than it", () => {
    const hub = new MemoryHub();
    let clock = 1_000;
    const now = () => clock;
    const pc = makeEngine("pc", hub, now);
    const mac = makeEngine("mac", hub, now);

    clock = 2_000;
    pc.engine
      .recordAndApply({ kind: "today", recordId: "tab-1", field: "title", value: "Docs" })
      .pipe(Effect.runSync);
    pc.engine.syncNow().pipe(Effect.runSync);
    mac.engine.syncNow().pipe(Effect.runSync);

    clock = 3_000;
    pc.engine
      .recordAndApply({
        kind: "today",
        recordId: "tab-1",
        field: null,
        value: null,
        deleted: true,
      })
      .pipe(Effect.runSync);
    pc.engine.syncNow().pipe(Effect.runSync);

    // The Mac's edit is stamped before it sees the tombstone, so it loses.
    clock = 2_500;
    mac.engine
      .recordAndApply({ kind: "today", recordId: "tab-1", field: "title", value: "Stale" })
      .pipe(Effect.runSync);
    mac.engine.syncNow().pipe(Effect.runSync);
    pc.engine.syncNow().pipe(Effect.runSync);

    assert.isTrue(pc.target.isDeleted("today", "tab-1"));
    assert.isTrue(mac.target.isDeleted("today", "tab-1"));
  });

  it("does not loop when the hub has nothing new", () => {
    const hub = new MemoryHub();
    const pc = makeEngine("pc", hub, () => 1_000);
    const result = pc.engine.syncNow().pipe(Effect.runSync);
    assert.strictEqual(result.pushed, 0);
    assert.strictEqual(result.applied, 0);
  });
});

describe("store target", () => {
  it.effect("creates a space and an item from converged records", () =>
    Effect.gen(function* () {
      const store = yield* SlpBrowserStore;
      const log = new SyncLog(new NodeSqlite.DatabaseSync(":memory:"));
      const target = makeStoreSyncTarget(store, log);
      yield* target.applyRecord({
        kind: "space",
        recordId: "space-1",
        fields: { name: "Clients", position: 1, profileId: "default" },
        deleted: false,
      });
      yield* target.applyRecord({
        kind: "today",
        recordId: "tab-1",
        fields: {
          kind: "today",
          spaceId: "space-1",
          url: "https://example.com/a",
          title: "Example",
          position: 1,
        },
        deleted: false,
      });
      const snapshot = yield* store.snapshot();
      assert.strictEqual(snapshot.spaces.length, 1);
      assert.strictEqual(snapshot.spaces[0]?.name, "Clients");
      assert.strictEqual(snapshot.items.length, 1);
      assert.strictEqual(snapshot.items[0]?.url, "https://example.com/a");

      const localItemId = log.localId("today", "tab-1");
      assert.isNotNull(localItemId);

      yield* target.applyRecord({
        kind: "today",
        recordId: "tab-1",
        fields: { title: "Renamed" },
        deleted: false,
      });
      const after = yield* store.snapshot();
      assert.strictEqual(after.items[0]?.title, "Renamed");

      yield* target.applyRecord({
        kind: "today",
        recordId: "tab-1",
        fields: {},
        deleted: true,
      });
      const deleted = yield* store.snapshot();
      assert.strictEqual(deleted.items.length, 0);
    }).pipe(
      Effect.provide(
        Layer.effect(
          SlpBrowserStore,
          openForTest({ database: new NodeSqlite.DatabaseSync(":memory:") }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
      Effect.scoped,
    ),
  );
});
