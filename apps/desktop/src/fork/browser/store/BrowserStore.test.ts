import * as NodeSqlite from "node:sqlite";
import * as FileSystem from "effect/FileSystem";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type {
  BrowserItem,
  BrowserItemId,
  BrowserUrl,
  BrowserWindowState,
  SpaceId,
  Split,
} from "@t3tools/contracts";

import { BROWSER_STORE_MIGRATIONS, BROWSER_STORE_SCHEMA_VERSION } from "./migrations.ts";
import { openForTest, SlpBrowserStore } from "./BrowserStore.ts";

const withStore = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideServiceEffect(
      SlpBrowserStore,
      openForTest({ database: new NodeSqlite.DatabaseSync(":memory:") }),
    ),
    Effect.provide(NodeServices.layer),
  );

const makeSpace = (name = "Space") =>
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    return yield* store.createSpace({ name });
  });

const makeToday = (spaceId: SpaceId, url: string, title = url) =>
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    return yield* store.createItem({ kind: "today", spaceId, url, title });
  });

describe("SlpBrowserStore migrations", () => {
  it.effect("creates every table on a fresh database and records the schema version", () =>
    Effect.gen(function* () {
      const db = new NodeSqlite.DatabaseSync(":memory:");
      yield* Effect.provideServiceEffect(
        SlpBrowserStore,
        openForTest({ database: db }),
      )(Effect.void).pipe(Effect.provide(NodeServices.layer));
      const tables = new Set(
        (
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
            name: string;
          }>
        ).map((row) => row.name),
      );
      for (const table of [
        "meta",
        "spaces",
        "items",
        "splits",
        "windows",
        "space_adblock",
        "history",
        "history_fts",
        "credentials",
        "credential_never_save",
        "agent_audit",
        "closed_items",
        "history_vectors",
        "download_rules",
        "app_state",
        "sync_ops",
        "boosts",
        "warmup_stats",
        "site_prefs",
        "agent_items",
      ]) {
        assert.isTrue(tables.has(table), `missing table ${table}`);
      }
      const version = (
        db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
          | { value: string }
          | undefined
      )?.value;
      assert.strictEqual(version, String(BROWSER_STORE_SCHEMA_VERSION));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("emits a revisioned BrowserStoreEvent for each flushed mutation batch", () =>
    Effect.gen(function* () {
      const events: Array<{ revision: number; changeTags: string[] }> = [];
      const db = new NodeSqlite.DatabaseSync(":memory:");
      yield* Effect.provideServiceEffect(
        SlpBrowserStore,
        openForTest({ database: db }),
      )(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          yield* store.subscribeEvents((event) => {
            events.push({
              revision: Number(event.revision),
              changeTags: event.changes.map((change) => change._tag),
            });
          });
          yield* store.createSpace({ name: "Watched" });
        }),
      ).pipe(Effect.provide(NodeServices.layer));
      assert.isAbove(events.length, 0);
      assert.isTrue(events.some((event) => event.changeTags.includes("SpacesUpserted")));
      for (let i = 1; i < events.length; i += 1) {
        assert.isAbove(events[i]!.revision, events[i - 1]!.revision);
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("reopens a file database without re-migrating or losing data", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "slp-store-" });
      const filePath = `${dir}/browser.sqlite`;
      const open = Effect.provideServiceEffect(SlpBrowserStore, openForTest({ filePath }));
      yield* open(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const space = yield* store.createSpace({ name: "Persisted" });
          yield* store.createItem({
            kind: "today",
            spaceId: space.id,
            url: "https://a.example",
            title: "A",
          });
        }),
      ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
      yield* open(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const spaces = yield* store.listSpaces();
          assert.strictEqual(spaces.length, 1);
          assert.strictEqual(spaces[0]!.name, "Persisted");
          const snapshot = yield* store.snapshot();
          assert.strictEqual(snapshot.items.length, 1);
        }),
      ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("SlpBrowserStore ordering", () => {
  it.effect("assigns contiguous positions and closes gaps on move and delete", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const space = yield* makeSpace();
        const a = yield* makeToday(space.id, "https://a.example");
        const b = yield* makeToday(space.id, "https://b.example");
        const c = yield* makeToday(space.id, "https://c.example");
        // Today tabs prepend (Arc semantics): order c,b,a at positions 0,1,2.
        let snapshot = yield* store.snapshot();
        let order = snapshot.items
          .filter((item) => item.spaceId === space.id)
          .sort((left, right) => left.position - right.position)
          .map((item) => item.id);
        assert.deepStrictEqual(order, [c.id, b.id, a.id]);
        assert.deepStrictEqual(
          order.map((id) => snapshot.items.find((item) => item.id === id)!.position),
          [0, 1, 2],
        );
        yield* store.moveItem({ itemId: a.id, index: 0 });
        snapshot = yield* store.snapshot();
        order = snapshot.items
          .filter((item) => item.spaceId === space.id)
          .sort((left, right) => left.position - right.position)
          .map((item) => item.id);
        assert.deepStrictEqual(order, [a.id, c.id, b.id]);
        assert.deepStrictEqual(
          order.map((id) => snapshot.items.find((item) => item.id === id)!.position),
          [0, 1, 2],
        );
        yield* store.deleteItems([c.id]);
        snapshot = yield* store.snapshot();
        const remaining = snapshot.items
          .filter((item) => item.spaceId === space.id && item.archivedAt === null)
          .sort((left, right) => left.position - right.position);
        assert.deepStrictEqual(
          remaining.map((item) => item.position),
          [0, 1],
        );
        assert.deepStrictEqual(
          remaining.map((item) => item.id),
          [a.id, b.id],
        );
      }),
    ),
  );

  it.effect("rejects moving a folder into its own descendant", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const space = yield* makeSpace();
        const outer = yield* store.createItem({
          kind: "folder",
          spaceId: space.id,
          customTitle: "Outer",
        });
        const inner = yield* store.createItem({
          kind: "folder",
          spaceId: space.id,
          parentId: outer.id,
          customTitle: "Inner",
        });
        const failure = yield* store
          .moveItem({ itemId: outer.id, parentId: inner.id, index: 0 })
          .pipe(Effect.flip);
        assert.strictEqual(failure._tag, "SlpBrowserConstraint");
      }),
    ),
  );

  it.effect("reorders spaces with moveSpace keeping positions contiguous", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const one = yield* store.createSpace({ name: "One" });
        const two = yield* store.createSpace({ name: "Two" });
        const three = yield* store.createSpace({ name: "Three" });
        yield* store.moveSpace({ spaceId: three.id, index: 0 });
        const spaces = [...(yield* store.listSpaces())].sort(
          (left: { position: number }, right: { position: number }) =>
            left.position - right.position,
        );
        assert.deepStrictEqual(
          spaces.map((space: { id: string }) => space.id),
          [three.id, one.id, two.id],
        );
        assert.deepStrictEqual(
          spaces.map((space: { position: number }) => space.position),
          [0, 1, 2],
        );
      }),
    ),
  );
});

describe("SlpBrowserStore archive", () => {
  it.effect(
    "archiveItems marks today items archived, clears live state, and restoreItem brings them back",
    () =>
      withStore(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const space = yield* makeSpace();
          const item = yield* makeToday(space.id, "https://old.example", "Old Page");
          yield* store.applyLive({
            itemId: item.id,
            tabId: "t1",
            windowId: null,
            loading: false,
            audible: false,
            muted: false,
            canGoBack: true,
            canGoForward: false,
          });
          yield* store.archiveItems([item.id]);
          const archived = yield* store.getItem(item.id);
          assert.isNotNull(archived.archivedAt);
          const live = yield* store.liveStates();
          const tombstone = live.find((entry) => entry.itemId === item.id);
          assert.isTrue(tombstone === undefined || tombstone.tabId === null);
          const restored = yield* store.restoreItem(item.id);
          assert.isNull(restored.archivedAt);
        }),
      ),
  );

  it.effect(
    "archiveSweep archives today items past the space archiveAfterMs and skips pinned",
    () =>
      withStore(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const space = yield* store.createSpace({ name: "Sweep", archiveAfterMs: 43_200_000 });
          const today = yield* makeToday(space.id, "https://old.example");
          const pinned = yield* store.createItem({
            kind: "pinned",
            spaceId: space.id,
            url: "https://pinned.example",
          });
          // Backdate lastShownAt beyond the delay by touching it with an old timestamp.
          yield* store.touchItemShown(today.id, "2001-01-01T00:00:00.000Z");
          yield* store.touchItemShown(pinned.id, "2001-01-01T00:00:00.000Z");
          const swept = yield* store.archiveSweep();
          assert.deepStrictEqual(swept, [today.id]);
          assert.isNotNull((yield* store.getItem(today.id)).archivedAt);
          assert.isNull((yield* store.getItem(pinned.id)).archivedAt);
        }),
      ),
  );

  it.effect("searchArchivedItems matches title and url among archived items only", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const space = yield* makeSpace();
        const live = yield* makeToday(space.id, "https://live.example", "Live Tab");
        const stale = yield* makeToday(space.id, "https://stale.example", "Stale Tab");
        const other = yield* makeToday(space.id, "https://other.example", "Different");
        yield* store.archiveItems([stale.id, other.id]);
        const results = yield* store.searchArchivedItems({ query: "stale" });
        assert.deepStrictEqual(
          results.map((item) => item.id),
          [stale.id],
        );
        const byTitle = yield* store.searchArchivedItems({ query: "Different" });
        assert.deepStrictEqual(
          byTitle.map((item) => item.id),
          [other.id],
        );
        assert.isUndefined(results.find((item) => item.id === live.id));
      }),
    ),
  );
});

describe("SlpBrowserStore splits", () => {
  it.effect("createSplit stores panes and dissolve cleans up", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const space = yield* makeSpace();
        const a = yield* makeToday(space.id, "https://a.example");
        const b = yield* makeToday(space.id, "https://b.example");
        const split = yield* store.createSplit({ spaceId: space.id, paneItemIds: [a.id, b.id] });
        assert.deepStrictEqual(split.paneItemIds, [a.id, b.id]);
        assert.deepStrictEqual(yield* store.splitIdsForItem(a.id), [split.id]);
        yield* store.dissolveSplit(split.id);
        assert.deepStrictEqual(yield* store.listSplits(), []);
      }),
    ),
  );

  it.effect("uses a caller's own id on a space, an item and a split", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const space = yield* store.createSpace({ id: "space-synced" as SpaceId, name: "Synced" });
        assert.strictEqual(space.id, "space-synced");
        const item = yield* store.createItem({
          id: "item-synced" as BrowserItem["id"],
          kind: "today",
          spaceId: space.id,
          url: "https://a.example",
        });
        assert.strictEqual(item.id, "item-synced");
        const other = yield* makeToday(space.id, "https://b.example");
        const split = yield* store.createSplit({
          id: "split-synced" as Split["id"],
          spaceId: space.id,
          paneItemIds: [item.id, other.id],
        });
        assert.strictEqual(split.id, "split-synced");
        const duplicate = yield* store
          .createItem({ id: "item-synced" as BrowserItem["id"], kind: "today", spaceId: space.id })
          .pipe(Effect.flip);
        assert.strictEqual(duplicate._tag, "SlpBrowserConstraint");
      }),
    ),
  );

  it.effect("deleting a pane item strips it from the split and dissolves when too small", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const space = yield* makeSpace();
        const a = yield* makeToday(space.id, "https://a.example");
        const b = yield* makeToday(space.id, "https://b.example");
        yield* store.createSplit({ spaceId: space.id, paneItemIds: [a.id, b.id] });
        yield* store.deleteItems([a.id]);
        assert.deepStrictEqual(yield* store.listSplits(), []);
        assert.deepStrictEqual(yield* store.splitIdsForItem(b.id), []);
      }),
    ),
  );
});

describe("SlpBrowserStore history", () => {
  it.effect("searchHistory finds recorded visits via FTS and clearHistory removes them", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        yield* store.recordVisit({
          url: "https://alpha.example/docs",
          title: "Alpha Docs",
          transition: "link",
        });
        yield* store.recordVisit({
          url: "https://beta.example",
          title: "Beta Home",
          transition: "typed",
        });
        const result = yield* store.searchHistory({ query: "alpha" });
        assert.strictEqual(result.matches.length, 1);
        assert.strictEqual(result.matches[0]!.url, "https://alpha.example/docs");
        yield* store.clearHistory({});
        const cleared = yield* store.searchHistory({ query: "alpha" });
        assert.strictEqual(cleared.matches.length, 0);
      }),
    ),
  );

  it.effect("recordVisit writes the page text and searchHistory finds it", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const historyId = yield* store.recordVisit({
          url: "https://docs.example.com/reconcile",
          title: "Reconciling invoices",
          transition: "link",
          text: "At the end of each quarter, reconcile every invoice against the ledger.",
        });
        assert.isAbove(historyId, 0);
        const byText = yield* store.searchHistory({ query: "ledger" });
        assert.strictEqual(byText.matches.length, 1);
        assert.strictEqual(byText.matches[0]!.url, "https://docs.example.com/reconcile");
        const byTitle = yield* store.searchHistory({ query: "reconciling" });
        assert.strictEqual(byTitle.matches.length, 1);
      }),
    ),
  );

  it.live("FTS search over 50k rows stays under the 16 ms budget", () =>
    Effect.gen(function* () {
      const db = new NodeSqlite.DatabaseSync(":memory:");
      const store = yield* openForTest({ database: db });
      yield* store.mutateImport(() => {
        for (let i = 0; i < 50_000; i += 1) {
          db.prepare(
            "INSERT INTO history (url, title, visitedAt, transition) VALUES (?, ?, ?, ?)",
          ).run(
            `https://site-${i % 500}.example/page/${i}`,
            `Page ${i} ${i % 7 === 0 ? "needle" : "hay"}`,
            "2024-01-01T00:00:00.000Z",
            "link",
          );
        }
      });
      const measured = yield* store.searchHistoryTimed({ query: "needle", limit: 50 });
      assert.isBelow(measured.elapsedMs, 16);
      assert.isAbove(measured.matches.length, 0);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("SlpBrowserStore window + sleep + closed items", () => {
  it.effect("persists window rows, sleep state, and the closed-item stack", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const space = yield* makeSpace();
        const windowId = "bw-test" as BrowserWindowState["id"];
        const state: BrowserWindowState = {
          id: windowId,
          kind: "browser",
          bounds: { x: 10, y: 20, width: 1200, height: 800 },
          maximized: false,
          activeSpaceId: space.id,
          activeItemId: null,
          sidebarWidth: 240,
          sidebarCollapsed: false,
          panelOpen: false,
          panelWidth: 420,
          panelThread: null,
        };
        yield* store.upsertWindowRow(state);
        const patched = yield* store.patchWindowRow(windowId, { maximized: true });
        assert.isTrue(patched.maximized);
        const item = yield* makeToday(space.id, "https://sleep.example");
        yield* store.saveSleepState(item.id, {
          entries: [{ url: "https://sleep.example", title: "Sleep" }],
          index: 0,
        });
        const sleep = yield* store.getSleepState(item.id);
        assert.strictEqual(sleep?.index, 0);
        yield* store.pushClosedItem(space.id, {
          url: "https://sleep.example",
          title: "Sleep",
          customTitle: null,
          faviconUrl: null,
        });
        const popped = yield* store.popClosedItem(space.id);
        assert.strictEqual(popped?.url, "https://sleep.example");
      }),
    ),
  );
});

const windowState = (
  id: string,
  spaceId: SpaceId,
  activeItemId: BrowserWindowState["activeItemId"],
): BrowserWindowState => ({
  id: id as BrowserWindowState["id"],
  kind: "browser",
  bounds: null,
  maximized: false,
  activeSpaceId: spaceId,
  activeItemId,
  sidebarWidth: 264,
  sidebarCollapsed: false,
  panelOpen: false,
  panelWidth: 360,
  panelThread: null,
});

const activeOf = (windowId: string) =>
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const snapshot = yield* store.snapshot();
    const row = snapshot.windows.find((candidate) => candidate.id === windowId);
    const active = row?.activeItemId ?? null;
    assert.isTrue(active === null || snapshot.items.some((item) => item.id === active));
    return active;
  });

// New tabs go on top, so the list reads c, b, a.
const threeTabs = Effect.gen(function* () {
  const store = yield* SlpBrowserStore;
  const space = yield* makeSpace();
  const a = yield* makeToday(space.id, "https://a.example");
  const b = yield* makeToday(space.id, "https://b.example");
  const c = yield* makeToday(space.id, "https://c.example");
  return { store, space, a, b, c };
});

describe("SlpBrowserStore window selection", () => {
  it.effect("deleting the selected tab selects the next one, else the previous, else nothing", () =>
    withStore(
      Effect.gen(function* () {
        const { store, space, a, b, c } = yield* threeTabs;
        yield* store.upsertWindowRow(windowState("bw-1", space.id, b.id));
        yield* store.deleteItems([b.id]);
        assert.strictEqual(yield* activeOf("bw-1"), a.id);
        yield* store.deleteItems([a.id]);
        assert.strictEqual(yield* activeOf("bw-1"), c.id);
        yield* store.deleteItems([c.id]);
        assert.isNull(yield* activeOf("bw-1"));
      }),
    ),
  );

  it.effect("deleting another tab leaves the selection alone", () =>
    withStore(
      Effect.gen(function* () {
        const { store, space, a, b, c } = yield* threeTabs;
        yield* store.upsertWindowRow(windowState("bw-1", space.id, b.id));
        yield* store.deleteItems([a.id]);
        assert.strictEqual(yield* activeOf("bw-1"), b.id);
        yield* store.deleteItems([c.id]);
        assert.strictEqual(yield* activeOf("bw-1"), b.id);
      }),
    ),
  );

  it.effect("archiving the selected tab, alone or with others, moves every window on it", () =>
    withStore(
      Effect.gen(function* () {
        const { store, space, a, b, c } = yield* threeTabs;
        yield* store.upsertWindowRow(windowState("bw-1", space.id, b.id));
        yield* store.upsertWindowRow(windowState("bw-2", space.id, b.id));
        yield* store.upsertWindowRow(windowState("bw-3", space.id, a.id));
        yield* store.archiveItems([b.id]);
        assert.strictEqual(yield* activeOf("bw-1"), a.id);
        assert.strictEqual(yield* activeOf("bw-2"), a.id);
        assert.strictEqual(yield* activeOf("bw-3"), a.id);
        yield* store.archiveItems([a.id, c.id]);
        assert.isNull(yield* activeOf("bw-1"));
        assert.isNull(yield* activeOf("bw-3"));
      }),
    ),
  );

  it.effect("an expired selected tab hands the window to its neighbour", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const space = yield* store.createSpace({ name: "Sweep", archiveAfterMs: 43_200_000 });
        const a = yield* makeToday(space.id, "https://a.example");
        const b = yield* makeToday(space.id, "https://b.example");
        const c = yield* makeToday(space.id, "https://c.example");
        yield* store.upsertWindowRow(windowState("bw-1", space.id, b.id));
        yield* store.touchItemShown(b.id, "2001-01-01T00:00:00.000Z");
        const swept = yield* store.archiveSweep();
        assert.deepStrictEqual(swept, [b.id]);
        assert.strictEqual(yield* activeOf("bw-1"), a.id);
        assert.isNotNull(c);
      }),
    ),
  );

  it.effect("a window never takes a selection that is not in the snapshot", () =>
    withStore(
      Effect.gen(function* () {
        const { store, space, a } = yield* threeTabs;
        yield* store.upsertWindowRow(windowState("bw-1", space.id, "itm_missing" as never));
        const picked = yield* activeOf("bw-1");
        assert.isNotNull(picked);
        yield* store.archiveItems([a.id]);
        const patched = yield* store.patchWindowRow("bw-1" as never, {
          activeItemId: a.id,
        });
        assert.notStrictEqual(patched.activeItemId, a.id);
        assert.strictEqual(yield* activeOf("bw-1"), patched.activeItemId);
      }),
    ),
  );

  it.effect("a store opened with a dangling selection repairs it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "slp-store-dangling-" });
      const filePath = `${dir}/browser.sqlite`;
      const open = Effect.provideServiceEffect(SlpBrowserStore, openForTest({ filePath }));
      const ids = yield* open(
        Effect.gen(function* () {
          const { store, space, a, b, c } = yield* threeTabs;
          yield* store.upsertWindowRow(windowState("bw-gone", space.id, b.id));
          yield* store.upsertWindowRow(windowState("bw-archived", space.id, b.id));
          yield* store.upsertWindowRow(windowState("bw-fine", space.id, a.id));
          yield* store.archiveItems([b.id]);
          return { a: a.id, b: b.id, c: c.id };
        }),
      ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
      const raw = new NodeSqlite.DatabaseSync(filePath);
      raw.prepare("UPDATE windows SET activeItemId = ? WHERE id = ?").run("itm_gone", "bw-gone");
      raw.prepare("UPDATE windows SET activeItemId = ? WHERE id = ?").run(ids.b, "bw-archived");
      raw.close();
      yield* open(
        Effect.gen(function* () {
          const gone = yield* activeOf("bw-gone");
          assert.isNotNull(gone);
          assert.strictEqual(yield* activeOf("bw-archived"), ids.a);
          assert.strictEqual(yield* activeOf("bw-fine"), ids.a);
        }),
      ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
      yield* open(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const rows = yield* store.listWindowRows();
          assert.isTrue(rows.every((row) => row.activeItemId !== "itm_gone"));
        }),
      ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("purges leftover ephemeral Ghost tab rows on store reopen", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "slp-store-ghost-" });
      const filePath = `${dir}/browser.sqlite`;
      const open = Effect.provideServiceEffect(SlpBrowserStore, openForTest({ filePath }));
      const ids = yield* open(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const space = yield* store.createSpace({ name: "Ops" });
          const normal = yield* store.createItem({
            kind: "today",
            spaceId: space.id,
            url: "https://normal.example.com",
            title: "Normal",
          });
          const ghost = yield* store.createItem({
            kind: "today",
            spaceId: space.id,
            url: "https://ghost.example.com",
            title: "Ghost",
            ghostPartition: "ghost-restart1234",
          });
          return { normal: normal.id, ghost: ghost.id };
        }),
      ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

      yield* open(
        Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const snap = yield* store.snapshot();
          assert.deepStrictEqual(
            snap.items.map((item) => item.id),
            [ids.normal],
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "preserves ordinary user tabs titled 'Ghost Tab', purges durable ghost rows, and quarantines ambiguous legacy rows without deletion",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = `${yield* fs.makeTempDirectoryScoped({ prefix: "slp-store-v4-upgrade-" })}/browser.sqlite`;
        const legacyDb = new NodeSqlite.DatabaseSync(path);
        try {
          for (const migration of BROWSER_STORE_MIGRATIONS.filter((entry) => entry.version <= 4)) {
            legacyDb.exec(migration.sql);
          }
          legacyDb.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '4')").run();
          legacyDb
            .prepare(
              `INSERT INTO spaces (id, name, icon, color, profileId, position, archiveAfterMs, searchEngine, createdAt)
               VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
            )
            .run("space-legacy", "Ops", "work", 1, 86400000, "google", "2026-11-27T10:00:00.000Z");

          const insertItem = legacyDb.prepare(
            `INSERT INTO items (id, spaceId, kind, parentId, position, url, title, customTitle, faviconUrl, pinnedUrl, keepAwake, collapsed, openerItemId, createdAt, lastShownAt, archivedAt, sleepState)
             VALUES (?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, 0, 0, ?, ?, NULL, NULL, NULL)`,
          );
          insertItem.run(
            "itm-user-today",
            "space-legacy",
            "today",
            1,
            "https://user.example.com",
            "User Today",
            null,
            null,
            null,
            "2026-11-27T10:01:00.000Z",
          );
          insertItem.run(
            "itm-user-pinned",
            "space-legacy",
            "pinned",
            2,
            "https://pinned.example.com",
            "Pinned",
            null,
            "https://pinned.example.com",
            null,
            "2026-11-27T10:02:00.000Z",
          );
          insertItem.run(
            "itm-durable-agent",
            "space-legacy",
            "agent",
            3,
            "https://agent.example.com",
            "Durable Agent",
            null,
            null,
            null,
            "2026-11-27T10:03:00.000Z",
          );
          // Normal user tab manually titled "Ghost Tab" MUST survive upgrade and startup intact.
          insertItem.run(
            "itm-user-titled-ghost",
            "space-legacy",
            "today",
            4,
            "https://docs.example.com/ghost-tab-guide",
            "Ghost Tab",
            "Ghost Tab",
            null,
            null,
            "2026-11-27T10:03:30.000Z",
          );
          // Ambiguous legacy agent-linked today item: MUST be quarantined without deleting user data.
          insertItem.run(
            "itm-legacy-agent-today",
            "space-legacy",
            "today",
            5,
            "https://ephemeral-agent.example.com",
            "Agent Ephemeral",
            null,
            null,
            null,
            "2026-11-27T10:04:00.000Z",
          );
          legacyDb
            .prepare(
              `INSERT INTO agent_items (itemId, runId, leaseOwner, navigation, checkpoint, updatedAt)
               VALUES (?, ?, NULL, '[]', NULL, ?)`,
            )
            .run("itm-legacy-agent-today", "run-legacy-1", "2026-11-27T10:04:00.000Z");
          // Ambiguous legacy child opened by an agent item: MUST be quarantined without deleting user data.
          insertItem.run(
            "itm-legacy-agent-opener",
            "space-legacy",
            "today",
            6,
            "https://opened-by-agent.example.com",
            "Agent Child",
            null,
            null,
            "itm-durable-agent",
            "2026-11-27T10:05:00.000Z",
          );
          // Durable ghost id row: purged on upgrade.
          insertItem.run(
            "ghost-legacy-id-99",
            "space-legacy",
            "today",
            7,
            "https://ghost-id.example.com",
            "Run step",
            null,
            null,
            null,
            "2026-11-27T10:06:00.000Z",
          );
          // Closed-history entries: ordinary tab titled "Ghost Tab" survives; durable ghost is purged; ambiguous agent entry is quarantined.
          const insertClosed = legacyDb.prepare(
            `INSERT INTO closed_items (spaceId, closedAt, snapshot)
             VALUES (?, ?, ?)`,
          );
          insertClosed.run(
            "space-legacy",
            "2026-11-27T10:07:00.000Z",
            JSON.stringify({
              title: "Ghost Tab",
              customTitle: "Ghost Tab",
              faviconUrl: null,
              url: "https://user-closed-ghost-title.example.com",
            }),
          );
          insertClosed.run(
            "space-legacy",
            "2026-11-27T10:07:30.000Z",
            JSON.stringify({
              id: "itm-closed-agent",
              kind: "agent",
              title: "Agent closed tab",
              customTitle: null,
              faviconUrl: null,
              url: "https://agent-closed.example.com",
            }),
          );
          insertClosed.run(
            "space-legacy",
            "2026-11-27T10:08:00.000Z",
            JSON.stringify({
              id: "ghost-closed-99",
              ghost: true,
              ghostPartition: "ghost-old-1",
              title: "Ephemeral ghost",
              customTitle: null,
              faviconUrl: null,
              url: "https://ghost.example.com",
            }),
          );
          legacyDb
            .prepare(
              `INSERT INTO windows (id, kind, bounds, maximized, activeSpaceId, activeItemId, sidebarWidth, sidebarCollapsed, panelOpen, panelWidth, panelThread)
               VALUES (?, 'browser', NULL, 0, ?, ?, 240, 0, 0, 360, NULL)`,
            )
            .run("bw-legacy", "space-legacy", "itm-legacy-agent-today");
        } finally {
          legacyDb.close();
        }

        const open = Effect.provideServiceEffect(SlpBrowserStore, openForTest({ filePath: path }));
        yield* open(
          Effect.gen(function* () {
            const store = yield* SlpBrowserStore;
            const snap = yield* store.snapshot();
            assert.deepStrictEqual(snap.items.map((item) => item.id).toSorted(), [
              "itm-durable-agent",
              "itm-legacy-agent-opener",
              "itm-legacy-agent-today",
              "itm-user-pinned",
              "itm-user-titled-ghost",
              "itm-user-today",
            ]);
            // Ordinary user tab titled "Ghost Tab" survives unquarantined!
            const userTitledGhost = snap.items.find((item) => item.id === "itm-user-titled-ghost");
            assert.isDefined(userTitledGhost);
            assert.isUndefined(userTitledGhost?.ghostQuarantined);
            assert.strictEqual(userTitledGhost?.title, "Ghost Tab");

            // Ambiguous legacy rows are preserved in DB but marked ghostQuarantined.
            const agentToday = snap.items.find((item) => item.id === "itm-legacy-agent-today");
            const agentChild = snap.items.find((item) => item.id === "itm-legacy-agent-opener");
            assert.isTrue(agentToday?.ghostQuarantined);
            assert.isTrue(agentChild?.ghostQuarantined);

            // Window selection repaired away from the quarantined item so it does not auto-wake.
            const winRows = yield* store.listWindowRows();
            assert.isDefined(winRows[0]?.activeItemId);
            assert.notStrictEqual(winRows[0]?.activeItemId, "itm-legacy-agent-today");
            assert.notStrictEqual(winRows[0]?.activeItemId, "itm-legacy-agent-opener");
            assert.isTrue(
              new Set([
                "itm-user-today",
                "itm-user-pinned",
                "itm-durable-agent",
                "itm-user-titled-ghost",
              ]).has(winRows[0]!.activeItemId!),
            );

            // popClosedItem skips purged ghost and quarantined agent entries, returning only the normal user tab titled "Ghost Tab".
            const popped = yield* store.popClosedItem("space-legacy" as SpaceId);
            assert.strictEqual(popped?.url, "https://user-closed-ghost-title.example.com");
            assert.strictEqual(popped?.title, "Ghost Tab");
            assert.isNull(yield* store.popClosedItem("space-legacy" as SpaceId));

            // Quarantined items cannot be pinned or converted.
            const quarantinePinErr = yield* store
              .updateItem({
                itemId: "itm-legacy-agent-today" as BrowserItemId,
                pinnedUrl: "https://ephemeral-agent.example.com" as BrowserUrl,
              })
              .pipe(Effect.flip);
            assert.include(String(quarantinePinErr), "quarantined");

            // Fresh ghostPartition item cannot be converted or pinned via store mutations.
            const liveGhost = yield* store.createItem({
              kind: "today",
              spaceId: "space-legacy" as SpaceId,
              url: "https://ghost.example.com",
              title: "Ghost",
              ghostPartition: "ghost-test-pin-block",
            });
            const pinErr = yield* store
              .updateItem({
                itemId: liveGhost.id,
                pinnedUrl: "https://ghost.example.com" as BrowserUrl,
              })
              .pipe(Effect.flip);
            assert.include(String(pinErr), "Ghost");
            const moveErr = yield* store
              .moveItem({ itemId: liveGhost.id, kind: "pinned", index: 0 })
              .pipe(Effect.flip);
            assert.include(String(moveErr), "Ghost");
          }),
        ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

        // Reopening the upgraded store (normal startup) MUST keep the user tab titled "Ghost Tab"
        // and keep the quarantined closed_items row intact in SQLite without deleting user data.
        yield* open(
          Effect.gen(function* () {
            const store = yield* SlpBrowserStore;
            const snap = yield* store.snapshot();
            assert.isDefined(snap.items.find((item) => item.id === "itm-user-titled-ghost"));
            assert.isUndefined(
              snap.items.find((item) => item.id === "itm-user-titled-ghost")?.ghostQuarantined,
            );
            assert.isTrue(
              snap.items.find((item) => item.id === "itm-legacy-agent-today")?.ghostQuarantined,
            );
          }),
        ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "quarantines ordinary-ID children of purged V5 ghost openers without harming live or closed user tab children",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = `${yield* fs.makeTempDirectoryScoped({ prefix: "slp-store-v5-ghost-child-" })}/browser.sqlite`;
        const legacyDb = new NodeSqlite.DatabaseSync(path);
        try {
          for (const migration of BROWSER_STORE_MIGRATIONS.filter((entry) => entry.version <= 5)) {
            legacyDb.exec(migration.sql);
          }
          legacyDb.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '5')").run();
          legacyDb
            .prepare(
              `INSERT INTO spaces (id, name, icon, color, profileId, position, archiveAfterMs, searchEngine, createdAt)
               VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
            )
            .run("space-v5", "Ops", "work", 1, 86400000, "google", "2026-11-27T10:00:00.000Z");

          const insertItem = legacyDb.prepare(
            `INSERT INTO items (id, spaceId, kind, parentId, position, url, title, customTitle, faviconUrl, pinnedUrl, keepAwake, collapsed, openerItemId, createdAt, lastShownAt, archivedAt, sleepState, ghostPartition)
             VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL, 0, 0, ?, ?, NULL, NULL, NULL, ?)`,
          );
          insertItem.run(
            "itm-v5-ghost-opener",
            "space-v5",
            "today",
            0,
            "https://ghost-opener.example.com",
            "Ephemeral Ghost Opener",
            null,
            "2026-11-27T10:00:01.000Z",
            "ghost-ephem-v5",
          );
          insertItem.run(
            "itm-v5-ghost-child",
            "space-v5",
            "today",
            1,
            "https://ghost-child.example.com",
            "Child From Ghost",
            "itm-v5-ghost-opener",
            "2026-11-27T10:00:02.000Z",
            null,
          );
          insertItem.run(
            "itm-v5-ghost-grandchild",
            "space-v5",
            "today",
            2,
            "https://ghost-grandchild.example.com",
            "Grandchild From Ghost",
            "itm-v5-ghost-child",
            "2026-11-27T10:00:03.000Z",
            null,
          );
          insertItem.run(
            "itm-v5-ghostid-child",
            "space-v5",
            "today",
            3,
            "https://ghostid-child.example.com",
            "Child From Ghost ID",
            "ghost-v5-opener",
            "2026-11-27T10:00:04.000Z",
            null,
          );
          // Live user parent and its child.
          insertItem.run(
            "itm-v5-live-parent",
            "space-v5",
            "today",
            4,
            "https://user-live-parent.example.com",
            "Live Parent",
            null,
            "2026-11-27T10:00:05.000Z",
            null,
          );
          insertItem.run(
            "itm-v5-live-child",
            "space-v5",
            "today",
            5,
            "https://user-live-child.example.com",
            "Live Child",
            "itm-v5-live-parent",
            "2026-11-27T10:00:06.000Z",
            null,
          );
          // Child whose normal user parent was closed into closed_items using the historical
          // pre-upgrade snapshot format WITHOUT an `id` field.
          insertItem.run(
            "itm-v5-closed-parent-child",
            "space-v5",
            "today",
            6,
            "https://user-closed-parent-child.example.com",
            "Child With Historical Closed Parent",
            "itm-v5-closed-parent",
            "2026-11-27T10:00:07.000Z",
            null,
          );
          const insertClosed = legacyDb.prepare(
            `INSERT INTO closed_items (spaceId, closedAt, snapshot) VALUES (?, ?, ?)`,
          );
          // Historical closed_items.snapshot written before this commit had NO `id` field.
          insertClosed.run(
            "space-v5",
            "2026-11-27T10:00:08.000Z",
            JSON.stringify({
              url: "https://closed-parent.example.com",
              title: "Closed Parent",
              customTitle: null,
              faviconUrl: null,
            }),
          );
          // Closed child of the purged V5 ghost opener must be quarantined and skipped by reopen.
          insertClosed.run(
            "space-v5",
            "2026-11-27T10:00:09.000Z",
            JSON.stringify({
              url: "https://closed-ghost-child.example.com",
              title: "Closed Ghost Child",
              customTitle: null,
              faviconUrl: null,
              openerItemId: "itm-v5-ghost-opener",
            }),
          );
          legacyDb
            .prepare(
              `INSERT INTO windows (id, kind, bounds, maximized, activeSpaceId, activeItemId, sidebarWidth, sidebarCollapsed, panelOpen, panelWidth, panelThread)
               VALUES (?, 'browser', NULL, 0, ?, ?, 240, 0, 0, 360, NULL)`,
            )
            .run("bw-v5", "space-v5", "itm-v5-ghost-child");
        } finally {
          legacyDb.close();
        }

        const open = Effect.provideServiceEffect(SlpBrowserStore, openForTest({ filePath: path }));
        yield* open(
          Effect.gen(function* () {
            const store = yield* SlpBrowserStore;
            const snap = yield* store.snapshot();
            assert.isUndefined(snap.items.find((item) => item.id === "itm-v5-ghost-opener"));
            assert.isTrue(
              snap.items.find((item) => item.id === "itm-v5-ghost-child")?.ghostQuarantined,
            );
            assert.isTrue(
              snap.items.find((item) => item.id === "itm-v5-ghost-grandchild")?.ghostQuarantined,
            );
            assert.isTrue(
              snap.items.find((item) => item.id === "itm-v5-ghostid-child")?.ghostQuarantined,
            );
            assert.isUndefined(
              snap.items.find((item) => item.id === "itm-v5-live-parent")?.ghostQuarantined,
            );
            assert.isUndefined(
              snap.items.find((item) => item.id === "itm-v5-live-child")?.ghostQuarantined,
            );
            assert.isUndefined(
              snap.items.find((item) => item.id === "itm-v5-closed-parent-child")?.ghostQuarantined,
            );

            const pinErr = yield* store
              .updateItem({
                itemId: "itm-v5-ghost-child" as BrowserItemId,
                pinnedUrl: "https://ghost-child.example.com" as BrowserUrl,
              })
              .pipe(Effect.flip);
            assert.include(String(pinErr), "quarantined");

            const popped = yield* store.popClosedItem("space-v5" as SpaceId);
            assert.strictEqual(popped?.url, "https://closed-parent.example.com");
            assert.isNull(yield* store.popClosedItem("space-v5" as SpaceId));

            const winRows = yield* store.listWindowRows();
            assert.isTrue(
              new Set([
                "itm-v5-live-parent",
                "itm-v5-live-child",
                "itm-v5-closed-parent-child",
              ]).has(winRows[0]!.activeItemId!),
            );
          }),
        ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "spares ordinary children of historically closed parents on already-applied V6 upgrades while quarantining positive ghost provenance",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = `${yield* fs.makeTempDirectoryScoped({ prefix: "slp-store-v6-upgrade-" })}/browser.sqlite`;
        const legacyDb = new NodeSqlite.DatabaseSync(path);
        try {
          for (const migration of BROWSER_STORE_MIGRATIONS.filter((entry) => entry.version <= 5)) {
            legacyDb.exec(migration.sql);
          }
          // Simulate a database pinned at schema_version = 6 whose historical closed_items
          // snapshots were written WITHOUT an `id` field.
          legacyDb.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '6')").run();
          legacyDb
            .prepare(
              `INSERT INTO spaces (id, name, icon, color, profileId, position, archiveAfterMs, searchEngine, createdAt)
               VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
            )
            .run("space-v6", "Ops", "work", 1, 86400000, "google", "2026-11-27T11:00:00.000Z");

          const insertItem = legacyDb.prepare(
            `INSERT INTO items (id, spaceId, kind, parentId, position, url, title, customTitle, faviconUrl, pinnedUrl, keepAwake, collapsed, openerItemId, createdAt, lastShownAt, archivedAt, sleepState, ghostPartition)
             VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL, 0, 0, ?, ?, NULL, NULL, NULL, NULL)`,
          );
          // Positive ghost provenance: explicit `ghost-*` opener ID and its descendant.
          insertItem.run(
            "itm-v6-ghostid-orphan",
            "space-v6",
            "today",
            0,
            "https://orphan-ghostid.example.com",
            "Ghost ID Orphan",
            "ghost-already-deleted",
            "2026-11-27T11:00:01.000Z",
          );
          insertItem.run(
            "itm-v6-ghostid-grandchild",
            "space-v6",
            "today",
            1,
            "https://orphan-ghostid-grandchild.example.com",
            "Ghost ID Grandchild",
            "itm-v6-ghostid-orphan",
            "2026-11-27T11:00:02.000Z",
          );
          // Positive agent provenance: unpinned today item linked in `agent_items` and its child.
          insertItem.run(
            "itm-v6-agent-today",
            "space-v6",
            "today",
            2,
            "https://agent-today.example.com",
            "Unpinned Agent Tab",
            null,
            "2026-11-27T11:00:03.000Z",
          );
          legacyDb
            .prepare(
              `INSERT INTO agent_items (itemId, runId, leaseOwner, navigation, checkpoint, updatedAt)
               VALUES (?, ?, NULL, '[]', NULL, ?)`,
            )
            .run("itm-v6-agent-today", "run-v6-1", "2026-11-27T11:00:03.000Z");
          insertItem.run(
            "itm-v6-agent-child",
            "space-v6",
            "today",
            3,
            "https://agent-child.example.com",
            "Unpinned Agent Child",
            "itm-v6-agent-today",
            "2026-11-27T11:00:04.000Z",
          );
          // Live user parent and its child.
          insertItem.run(
            "itm-v6-live-parent",
            "space-v6",
            "today",
            4,
            "https://live-parent.example.com",
            "Live Parent",
            null,
            "2026-11-27T11:00:05.000Z",
          );
          insertItem.run(
            "itm-v6-live-child",
            "space-v6",
            "today",
            5,
            "https://live-child.example.com",
            "Live Child",
            "itm-v6-live-parent",
            "2026-11-27T11:00:06.000Z",
          );
          // Ordinary child whose normal parent was closed with historical snapshot lacking `id`.
          insertItem.run(
            "itm-v6-closed-parent-child",
            "space-v6",
            "today",
            6,
            "https://closed-parent-child.example.com",
            "Normal Child Of Closed Parent",
            "itm-v6-normal-closed-parent",
            "2026-11-27T11:00:07.000Z",
          );
          // Ordinary child whose normal parent was closed and evicted from closed_items entirely.
          insertItem.run(
            "itm-v6-evicted-parent-child",
            "space-v6",
            "today",
            7,
            "https://evicted-parent-child.example.com",
            "Normal Child Of Evicted Parent",
            "itm-v6-evicted-closed-parent",
            "2026-11-27T11:00:08.000Z",
          );
          const insertClosed = legacyDb.prepare(
            `INSERT INTO closed_items (spaceId, closedAt, snapshot) VALUES (?, ?, ?)`,
          );
          // Historical pre-upgrade closed_items.snapshot WITHOUT `id`.
          insertClosed.run(
            "space-v6",
            "2026-11-27T11:00:09.000Z",
            JSON.stringify({
              url: "https://normal-closed-parent.example.com",
              title: "Normal Closed Parent",
              customTitle: null,
              faviconUrl: null,
            }),
          );
          // Closed row with positive ghost opener provenance must be quarantined and skipped.
          insertClosed.run(
            "space-v6",
            "2026-11-27T11:00:10.000Z",
            JSON.stringify({
              url: "https://closed-ghostid-child.example.com",
              title: "Closed Ghost Child",
              customTitle: null,
              faviconUrl: null,
              openerItemId: "ghost-already-deleted",
            }),
          );
          legacyDb
            .prepare(
              `INSERT INTO windows (id, kind, bounds, maximized, activeSpaceId, activeItemId, sidebarWidth, sidebarCollapsed, panelOpen, panelWidth, panelThread)
               VALUES (?, 'browser', NULL, 0, ?, ?, 240, 0, 0, 360, NULL)`,
            )
            .run("bw-v6", "space-v6", "itm-v6-ghostid-orphan");
        } finally {
          legacyDb.close();
        }

        const open = Effect.provideServiceEffect(SlpBrowserStore, openForTest({ filePath: path }));
        yield* open(
          Effect.gen(function* () {
            const store = yield* SlpBrowserStore;
            const snap = yield* store.snapshot();
            // Positive ghost/agent provenance rows are quarantined.
            assert.isTrue(
              snap.items.find((item) => item.id === "itm-v6-ghostid-orphan")?.ghostQuarantined,
            );
            assert.isTrue(
              snap.items.find((item) => item.id === "itm-v6-ghostid-grandchild")?.ghostQuarantined,
            );
            assert.isTrue(
              snap.items.find((item) => item.id === "itm-v6-agent-today")?.ghostQuarantined,
            );
            assert.isTrue(
              snap.items.find((item) => item.id === "itm-v6-agent-child")?.ghostQuarantined,
            );
            // Ordinary user tabs (including children of historically closed parents without `id`) are SPARED.
            assert.isUndefined(
              snap.items.find((item) => item.id === "itm-v6-live-parent")?.ghostQuarantined,
            );
            assert.isUndefined(
              snap.items.find((item) => item.id === "itm-v6-live-child")?.ghostQuarantined,
            );
            assert.isUndefined(
              snap.items.find((item) => item.id === "itm-v6-closed-parent-child")?.ghostQuarantined,
            );
            assert.isUndefined(
              snap.items.find((item) => item.id === "itm-v6-evicted-parent-child")
                ?.ghostQuarantined,
            );

            const pinErr = yield* store
              .updateItem({
                itemId: "itm-v6-ghostid-orphan" as BrowserItemId,
                pinnedUrl: "https://orphan-ghostid.example.com" as BrowserUrl,
              })
              .pipe(Effect.flip);
            assert.include(String(pinErr), "quarantined");

            const popped = yield* store.popClosedItem("space-v6" as SpaceId);
            assert.strictEqual(popped?.url, "https://normal-closed-parent.example.com");
            assert.isNull(yield* store.popClosedItem("space-v6" as SpaceId));

            const winRows = yield* store.listWindowRows();
            assert.isTrue(
              new Set([
                "itm-v6-live-parent",
                "itm-v6-live-child",
                "itm-v6-closed-parent-child",
                "itm-v6-evicted-parent-child",
              ]).has(winRows[0]!.activeItemId!),
            );
          }),
        ).pipe(Effect.provide(NodeServices.layer), Effect.scoped);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
