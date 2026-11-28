import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { BrowserItemId } from "@t3tools/contracts";

import { BoostStore } from "../../boosts/BoostStore.ts";
import { make as makeDurableTabs } from "../../durableTabs/DurableTabs.ts";
import { SyncLog } from "../../sync/SyncLog.ts";
import { WarmupStats } from "../../warmup/WarmupService.ts";
import { openWithConnectionForTest } from "./BrowserStore.ts";

const freshFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectory({ prefix: "wh-shared-db-" });
  return path.join(directory, "browser.sqlite");
});

describe("one connection to browser.sqlite", () => {
  it.effect(
    "a second connection fails while the store holds its write; that is preview 2's quit",
    () =>
      Effect.gen(function* () {
        const file = yield* freshFile;
        const { service: store } = yield* openWithConnectionForTest({ filePath: file });
        yield* store.createSpace({ name: "Work" });
        const other = new NodeSqlite.DatabaseSync(file);
        other.exec("PRAGMA busy_timeout = 50");
        assert.throws(() => other.exec("CREATE TABLE probe (id INTEGER)"), /locked|busy/);
        other.close();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "every desktop store starts on the shared connection and saves while the store writes",
    () =>
      Effect.gen(function* () {
        const file = yield* freshFile;
        const { service: store, connection } = yield* openWithConnectionForTest({ filePath: file });
        const space = yield* store.createSpace({ name: "Work" });

        const results = yield* Effect.all(
          [
            Effect.sync(() => new SyncLog(connection).pendingCount()),
            Effect.sync(() => {
              const stats = new WarmupStats(connection);
              stats.recordSwitch(
                null,
                "item-a" as BrowserItemId,
                DateTime.toDateUtc(DateTime.makeUnsafe(0)),
              );
              return stats.all().length;
            }),
            Effect.sync(() => new BoostStore(connection).list().length),
            makeDurableTabs(connection).pipe(Effect.flatMap((tabs) => tabs.list)),
            store.createItem({
              kind: "today",
              spaceId: space.id,
              url: "https://example.com/" as never,
            }),
          ],
          { concurrency: "unbounded" },
        );
        assert.strictEqual(results[1], 1);
        yield* store.flush();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
