import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type {
  BrowserNavigationEntry,
  BrowserWindowState,
  DesktopPreviewTabState,
} from "@t3tools/contracts";

import * as FileSystem from "effect/FileSystem";

import { SlpBrowserStore, openForTest } from "../store/BrowserStore.ts";
import { BROWSER_STORE_MIGRATIONS } from "../store/migrations.ts";
import { SlpBrowserTabBackend, SlpBrowserTabs, SlpBrowserTabsLive } from "./TabEngine.ts";
import {
  captureSleepState,
  restoreSleepState,
  trimSleepEntries,
  type NavigationHistoryLike,
} from "./SleepWake.ts";
import { leaseCheckLayer } from "../../bridge/AgentHooks.ts";

class FakeHistory implements NavigationHistoryLike {
  entries: ReadonlyArray<{ url: string; title: string; pageState?: string | undefined }>;
  activeIndex: number;
  restoredWith: { entries: ReadonlyArray<BrowserNavigationEntry>; index?: number } | null = null;

  constructor(
    entries: Array<{ url: string; title: string; pageState?: string | undefined }>,
    activeIndex: number,
  ) {
    this.entries = entries;
    this.activeIndex = activeIndex;
  }
  getAllEntries() {
    return this.entries;
  }
  getActiveIndex() {
    return this.activeIndex;
  }
  restore(options: { entries: ReadonlyArray<BrowserNavigationEntry>; index?: number }) {
    this.restoredWith = options;
    this.entries = [...options.entries];
    if (options.index !== undefined) this.activeIndex = options.index;
    return true;
  }
}

const tabState = (
  tabId: string,
  webContentsId: number | null,
  url: string,
  title = url,
): DesktopPreviewTabState => ({
  tabId,
  webContentsId,
  navStatus: { kind: "Success", url, title },
  canGoBack: false,
  canGoForward: false,
  zoomFactor: 1,
  pictureInPicture: false,
  colorScheme: "system",
  audioMuted: false,
  audible: false,
  controller: "human",
  capturing: false,
  updatedAt: "2024-01-01T00:00:00.000Z",
});

describe("SleepWake helpers", () => {
  it.effect("captureSleepState stores the back stack and active index verbatim", () =>
    Effect.gen(function* () {
      const history = new FakeHistory(
        [
          { url: "https://a.example/1", title: "A1" },
          { url: "https://a.example/2", title: "A2" },
          { url: "https://a.example/3", title: "A3" },
        ],
        1,
      );
      const state = captureSleepState(history)!;
      assert.deepStrictEqual(
        state.entries.map((entry) => entry.url),
        ["https://a.example/1", "https://a.example/2", "https://a.example/3"],
      );
      assert.strictEqual(state.index, 1);
      const restored = new FakeHistory([], 0);
      yield* Effect.promise(() => restoreSleepState(restored, state));
      assert.deepStrictEqual(
        restored.getAllEntries().map((entry) => entry.url),
        ["https://a.example/1", "https://a.example/2", "https://a.example/3"],
      );
      assert.strictEqual(restored.getActiveIndex(), 1);
    }),
  );

  it.effect("captureSleepState returns null for an empty history and trims over the cap", () =>
    Effect.sync(() => {
      assert.isNull(captureSleepState(new FakeHistory([], 0)));
      const entries = Array.from({ length: 250 }, (_, i) => ({
        url: `https://x.example/${i}`,
        title: `T${i}`,
      }));
      const trimmed = trimSleepEntries(entries, 200);
      assert.strictEqual(trimmed.entries.length, 200);
      assert.strictEqual(trimmed.entries[trimmed.index]!.url, "https://x.example/200");
      assert.isTrue(trimmed.index >= 0 && trimmed.index < 200);
    }),
  );
});

describe("SlpBrowserTabs sleep/wake", () => {
  it.effect(
    "sleep captures the guest back stack; wake restores it into the new guest verbatim",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        let tabListener: (tabId: string, state: DesktopPreviewTabState) => void = () => {};
        const histories = new Map<number, FakeHistory>();
        const backend = SlpBrowserTabBackend.of({
          createTab: () => Effect.void,
          closeTab: () => Effect.void,
          navigate: () => Effect.void,
          navigationHistoryFor: (webContentsId: number) =>
            Effect.succeed(histories.get(webContentsId) ?? null),
          subscribeTabState: (listener: typeof tabListener) =>
            Effect.sync(() => {
              tabListener = listener;
            }),
          subscribeOpenLinks: () => Effect.void,
        });
        const deps = Layer.mergeAll(
          Layer.effect(SlpBrowserStore, openForTest({ database: db })),
          Layer.succeed(SlpBrowserTabBackend, backend),
          leaseCheckLayer,
        );
        yield* Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const tabs = yield* SlpBrowserTabs;
          const space = yield* store.createSpace({ name: "Sleep" });
          const item = yield* store.createItem({
            kind: "today",
            spaceId: space.id,
            url: "https://start.example",
            title: "Start",
          });
          yield* tabs.start();
          // Wake the item, attach a guest whose webContents has a 3-entry back stack.
          yield* tabs.wakeItem(item.id, null);
          const oldHistory = new FakeHistory(
            [
              { url: "https://start.example", title: "Start" },
              { url: "https://mid.example", title: "Middle" },
              { url: "https://end.example", title: "End" },
            ],
            2,
          );
          histories.set(11, oldHistory);
          const live = yield* store.liveStates();
          const tabId = live.find((entry) => entry.itemId === item.id)!.tabId!;
          tabListener(tabId, tabState(tabId, 11, "https://end.example", "End"));
          // Sleep: the back stack should land in the store.
          yield* tabs.sleepItem(item.id);
          const saved = yield* store.getSleepState(item.id);
          assert.isNotNull(saved);
          assert.deepStrictEqual(
            saved!.entries.map((entry) => entry.url),
            ["https://start.example", "https://mid.example", "https://end.example"],
          );
          assert.strictEqual(saved!.index, 2);
          // Wake again and attach a fresh guest: restore must replay the same stack.
          yield* tabs.wakeItem(item.id, null);
          const newHistory = new FakeHistory([{ url: "about:blank", title: "" }], 0);
          histories.set(22, newHistory);
          const live2 = yield* store.liveStates();
          const tabId2 = live2.find((entry) => entry.itemId === item.id)!.tabId!;
          tabListener(tabId2, tabState(tabId2, 22, "about:blank", ""));
          assert.isNotNull(newHistory.restoredWith);
          assert.deepStrictEqual(
            newHistory.restoredWith!.entries.map((entry) => entry.url),
            ["https://start.example", "https://mid.example", "https://end.example"],
          );
          assert.strictEqual(newHistory.restoredWith!.index, 2);
          assert.deepStrictEqual(
            newHistory.getAllEntries().map((entry) => entry.url),
            ["https://start.example", "https://mid.example", "https://end.example"],
          );
          assert.strictEqual(newHistory.getActiveIndex(), 2);
        }).pipe(
          Effect.provide(Layer.mergeAll(deps, SlpBrowserTabsLive.pipe(Layer.provideMerge(deps)))),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "a click on a guest woken without a window hands that guest to the clicked window",
    () =>
      Effect.gen(function* () {
        const backend = SlpBrowserTabBackend.of({
          createTab: () => Effect.void,
          closeTab: () => Effect.void,
          navigate: () => Effect.void,
          navigationHistoryFor: () => Effect.succeed(null),
          subscribeTabState: () => Effect.void,
          subscribeOpenLinks: () => Effect.void,
        });
        const deps = Layer.mergeAll(
          Layer.effect(
            SlpBrowserStore,
            openForTest({ database: new NodeSqlite.DatabaseSync(":memory:") }),
          ),
          Layer.succeed(SlpBrowserTabBackend, backend),
          leaseCheckLayer,
        );
        yield* Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const tabs = yield* SlpBrowserTabs;
          const space = yield* store.createSpace({ name: "Restore" });
          const item = yield* store.createItem({
            kind: "today",
            spaceId: space.id,
            url: "https://restored.example",
            title: "Restored",
          });
          const browserWindow: BrowserWindowState = {
            id: "bw-restore" as BrowserWindowState["id"],
            kind: "browser",
            bounds: null,
            maximized: false,
            activeSpaceId: space.id,
            activeItemId: null,
            sidebarWidth: 264,
            sidebarCollapsed: false,
            panelOpen: false,
            panelWidth: 360,
            panelThread: null,
          };
          yield* store.upsertWindowRow(browserWindow);
          const windowId = browserWindow.id;
          yield* tabs.start();
          yield* tabs.wakeItem(item.id);
          const warm = (yield* store.liveStates()).find((entry) => entry.itemId === item.id);
          assert.isNull(warm!.windowId);
          yield* tabs.activateItem({ windowId, itemId: item.id });
          const clicked = (yield* store.liveStates()).find((entry) => entry.itemId === item.id);
          assert.strictEqual(clicked!.windowId, windowId);
        }).pipe(
          Effect.provide(Layer.mergeAll(deps, SlpBrowserTabsLive.pipe(Layer.provideMerge(deps)))),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("renderer item creation activates and wakes the guest in the requesting window", () =>
    Effect.gen(function* () {
      const backend = SlpBrowserTabBackend.of({
        createTab: () => Effect.void,
        closeTab: () => Effect.void,
        navigate: () => Effect.void,
        navigationHistoryFor: () => Effect.succeed(null),
        subscribeTabState: () => Effect.void,
        subscribeOpenLinks: () => Effect.void,
      });
      const deps = Layer.mergeAll(
        Layer.effect(
          SlpBrowserStore,
          openForTest({ database: new NodeSqlite.DatabaseSync(":memory:") }),
        ),
        Layer.succeed(SlpBrowserTabBackend, backend),
        leaseCheckLayer,
      );
      yield* Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const tabs = yield* SlpBrowserTabs;
        const space = yield* store.createSpace({ name: "Personal" });
        const browserWindow: BrowserWindowState = {
          id: "bw-test" as BrowserWindowState["id"],
          kind: "browser",
          bounds: null,
          maximized: false,
          activeSpaceId: space.id,
          activeItemId: null,
          sidebarWidth: 264,
          sidebarCollapsed: false,
          panelOpen: false,
          panelWidth: 360,
          panelThread: null,
        };
        yield* store.upsertWindowRow(browserWindow);
        const item = yield* tabs.createItem({
          kind: "today",
          spaceId: space.id,
          url: "https://peek.example",
          activateInWindowId: browserWindow.id,
        });
        const restoredWindow = yield* store.getWindowRow(browserWindow.id);
        const live = yield* store.liveStates();
        assert.strictEqual(restoredWindow.activeItemId, item.id);
        assert.strictEqual(
          live.find((entry) => entry.itemId === item.id)?.windowId,
          browserWindow.id,
        );
        assert.isString(live.find((entry) => entry.itemId === item.id)?.tabId);
      }).pipe(
        Effect.provide(Layer.mergeAll(deps, SlpBrowserTabsLive.pipe(Layer.provideMerge(deps)))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("closing the selected tab wakes the neighbour that takes its place", () =>
    Effect.gen(function* () {
      const backend = SlpBrowserTabBackend.of({
        createTab: () => Effect.void,
        closeTab: () => Effect.void,
        navigate: () => Effect.void,
        navigationHistoryFor: () => Effect.succeed(null),
        subscribeTabState: () => Effect.void,
        subscribeOpenLinks: () => Effect.void,
      });
      const deps = Layer.mergeAll(
        Layer.effect(
          SlpBrowserStore,
          openForTest({ database: new NodeSqlite.DatabaseSync(":memory:") }),
        ),
        Layer.succeed(SlpBrowserTabBackend, backend),
        leaseCheckLayer,
      );
      yield* Effect.gen(function* () {
        const store = yield* SlpBrowserStore;
        const tabs = yield* SlpBrowserTabs;
        const space = yield* store.createSpace({ name: "Personal" });
        const windowId = "bw-close" as BrowserWindowState["id"];
        yield* store.upsertWindowRow({
          id: windowId,
          kind: "browser",
          bounds: null,
          maximized: false,
          activeSpaceId: space.id,
          activeItemId: null,
          sidebarWidth: 264,
          sidebarCollapsed: false,
          panelOpen: false,
          panelWidth: 360,
          panelThread: null,
        });
        const first = yield* store.createItem({
          kind: "today",
          spaceId: space.id,
          url: "https://one.example",
        });
        const second = yield* tabs.createItem({
          kind: "today",
          spaceId: space.id,
          url: "https://two.example",
          activateInWindowId: windowId,
        });
        assert.isFalse(tabs.isLive(first.id));
        yield* tabs.deleteItems([second.id]);
        assert.strictEqual((yield* store.getWindowRow(windowId)).activeItemId, first.id);
        assert.isTrue(tabs.isLive(first.id));
        const live = yield* store.liveStates();
        assert.strictEqual(live.find((entry) => entry.itemId === first.id)?.windowId, windowId);
        yield* tabs.archiveItems([first.id]);
        assert.isNull((yield* store.getWindowRow(windowId)).activeItemId);
      }).pipe(
        Effect.provide(Layer.mergeAll(deps, SlpBrowserTabsLive.pipe(Layer.provideMerge(deps)))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "discards ephemeral Ghost tabs on sleep and refuses wake/activate so they never fall back to a persistent space profile",
    () =>
      Effect.gen(function* () {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        let tabListener: (tabId: string, state: DesktopPreviewTabState) => void = () => {};
        const histories = new Map<number, FakeHistory>();
        const backend = SlpBrowserTabBackend.of({
          createTab: () => Effect.void,
          closeTab: () => Effect.void,
          navigate: () => Effect.void,
          navigationHistoryFor: (webContentsId: number) =>
            Effect.succeed(histories.get(webContentsId) ?? null),
          subscribeTabState: (listener: typeof tabListener) =>
            Effect.sync(() => {
              tabListener = listener;
            }),
          subscribeOpenLinks: () => Effect.void,
        });
        const deps = Layer.mergeAll(
          Layer.effect(SlpBrowserStore, openForTest({ database: db })),
          Layer.succeed(SlpBrowserTabBackend, backend),
          leaseCheckLayer,
        );
        yield* Effect.gen(function* () {
          const store = yield* SlpBrowserStore;
          const tabs = yield* SlpBrowserTabs;
          const space = yield* store.createSpace({ name: "Work" });
          const windowId = "bw-ghost" as BrowserWindowState["id"];
          yield* store.upsertWindowRow({
            id: windowId,
            kind: "browser",
            bounds: null,
            maximized: false,
            activeSpaceId: space.id,
            activeItemId: null,
            sidebarWidth: 264,
            sidebarCollapsed: false,
            panelOpen: false,
            panelWidth: 360,
            panelThread: null,
          });
          yield* tabs.start();

          const ghostPartition = "ghost-ephemeral1234";
          const ghostItem = yield* tabs.createItem({
            kind: "today",
            spaceId: space.id,
            url: "https://ghost.example.com/session",
            title: "Ghost",
            ghostPartition,
          });
          yield* tabs.wakeItem(ghostItem.id, windowId, {
            partition: ghostPartition,
            ghost: true,
          });
          const liveBeforeSleep = (yield* store.liveStates()).find(
            (entry) => entry.itemId === ghostItem.id,
          );
          assert.strictEqual(liveBeforeSleep?.ghost, true);
          assert.strictEqual(liveBeforeSleep?.partition, ghostPartition);

          // Attach guest history and navigate; Ghost tab must NOT leak into browsing history.
          histories.set(
            77,
            new FakeHistory([{ url: "https://ghost.example.com/secret", title: "Secret" }], 0),
          );
          tabListener(
            liveBeforeSleep!.tabId!,
            tabState(liveBeforeSleep!.tabId!, 77, "https://ghost.example.com/secret", "Secret"),
          );

          // Sleep discards the ephemeral Ghost tab completely (no sleepState, no closed_items entry).
          yield* tabs.sleepItem(ghostItem.id);
          assert.isFalse(tabs.isLive(ghostItem.id));
          const sleepState = yield* store
            .getSleepState(ghostItem.id)
            .pipe(Effect.orElseSucceed(() => null));
          assert.isNull(sleepState);
          const itemAfterSleep = yield* store
            .getItem(ghostItem.id)
            .pipe(Effect.orElseSucceed(() => null));
          assert.isNull(itemAfterSleep);
          const reopened = yield* tabs.reopenClosedItem(windowId);
          assert.isNull(reopened);

          // Attempting to wake or activate the discarded Ghost tab MUST fail closed and never wake onto a persistent profile.
          const wakeErr = yield* tabs.wakeItem(ghostItem.id, windowId).pipe(Effect.flip);
          assert.include(wakeErr.message, "discarded");
          const activateErr = yield* tabs
            .activateItem({ windowId, itemId: ghostItem.id })
            .pipe(Effect.flip);
          assert.include(activateErr.message, "discarded");

          // A normal user tab manually titled "Ghost Tab" survives, wakes, closes, and reopens cleanly.
          const userGhostTitled = yield* tabs.createItem({
            kind: "today",
            spaceId: space.id,
            url: "https://user.example.com/ghost-tab",
            title: "Ghost Tab",
            customTitle: "Ghost Tab",
          });
          yield* tabs.wakeItem(userGhostTitled.id, windowId);
          assert.isTrue(tabs.isLive(userGhostTitled.id));
          yield* tabs.deleteItems([userGhostTitled.id]);
          const reopenedUserTab = yield* tabs.reopenClosedItem(windowId);
          assert.isNotNull(reopenedUserTab);
          assert.strictEqual(reopenedUserTab?.url, "https://user.example.com/ghost-tab");
          assert.strictEqual(reopenedUserTab?.title, "Ghost Tab");

          // Ghost or quarantined closed-history snapshots MUST NOT reopen as ordinary tabs.
          yield* store.pushClosedItem(space.id, {
            id: "ghost-closed-1",
            ghost: true,
            ghostPartition: "ghost-no-reopen",
            url: "https://secret.example.com",
            title: "Ghost",
            customTitle: null,
            faviconUrl: null,
          });
          yield* store.pushClosedItem(space.id, {
            id: "itm-quarantined-closed",
            quarantined: true,
            url: "https://quarantined.example.com",
            title: "Quarantined",
            customTitle: null,
            faviconUrl: null,
          });
          assert.isNull(yield* tabs.reopenClosedItem(windowId));
        }).pipe(
          Effect.provide(Layer.mergeAll(deps, SlpBrowserTabsLive.pipe(Layer.provideMerge(deps)))),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses to wake or activate quarantined legacy rows as ordinary tabs", () =>
    Effect.gen(function* () {
      const db = new NodeSqlite.DatabaseSync(":memory:");
      const store = yield* openForTest({ database: db });
      const space = yield* store.createSpace({ name: "Ops" });
      const windowId = "bw-quarantine" as BrowserWindowState["id"];
      yield* store.upsertWindowRow({
        id: windowId,
        kind: "browser",
        bounds: null,
        maximized: false,
        activeSpaceId: space.id,
        activeItemId: null,
        sidebarWidth: 240,
        sidebarCollapsed: false,
        panelOpen: false,
        panelWidth: 360,
        panelThread: null,
      });
      const normal = yield* store.createItem({
        kind: "today",
        spaceId: space.id,
        url: "https://quarantined.example.com",
        title: "Quarantined legacy tab",
      });
      // Inject a store wrapper returning ghostQuarantined: true on the legacy row and a quarantined closed snapshot.
      let poppedQuarantined = false;
      const wrappedStore = Layer.succeed(SlpBrowserStore, {
        ...store,
        getItem: (id) =>
          store
            .getItem(id)
            .pipe(
              Effect.map((item) =>
                item.id === normal.id ? { ...item, ghostQuarantined: true } : item,
              ),
            ),
        popClosedItem: () =>
          Effect.sync(() => {
            if (poppedQuarantined) return null;
            poppedQuarantined = true;
            return {
              id: "itm-legacy-q",
              url: "https://quarantined.example.com",
              title: "Legacy Agent Tab",
              customTitle: null,
              faviconUrl: null,
              quarantined: true,
            };
          }),
      });
      const backend = SlpBrowserTabBackend.of({
        createTab: () => Effect.void,
        closeTab: () => Effect.void,
        navigate: () => Effect.void,
        navigationHistoryFor: () => Effect.succeed(null),
        subscribeTabState: () => Effect.void,
        subscribeOpenLinks: () => Effect.void,
      });
      const deps = Layer.mergeAll(
        wrappedStore,
        Layer.succeed(SlpBrowserTabBackend, backend),
        leaseCheckLayer,
      );
      yield* Effect.gen(function* () {
        const tabs = yield* SlpBrowserTabs;
        const wakeErr = yield* tabs.wakeItem(normal.id, windowId).pipe(Effect.flip);
        assert.include(wakeErr.message, "quarantined");
        const actErr = yield* tabs.activateItem({ windowId, itemId: normal.id }).pipe(Effect.flip);
        assert.include(actErr.message, "quarantined");
        // TabEngine.reopenClosedItem itself must also skip quarantined closed snapshots fail-closed.
        assert.isNull(yield* tabs.reopenClosedItem(windowId));
      }).pipe(
        Effect.provide(Layer.mergeAll(deps, SlpBrowserTabsLive.pipe(Layer.provideMerge(deps)))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "blocks wake and activation for quarantined V5 and V6 ghost descendants while keeping normal user child tabs wakeable",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "slp-tabs-ghost-upgrade-" });

        const v5Path = `${dir}/v5.sqlite`;
        const v5Db = new NodeSqlite.DatabaseSync(v5Path);
        try {
          for (const migration of BROWSER_STORE_MIGRATIONS.filter((entry) => entry.version <= 5)) {
            v5Db.exec(migration.sql);
          }
          v5Db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '5')").run();
          v5Db
            .prepare(
              `INSERT INTO spaces (id, name, icon, color, profileId, position, archiveAfterMs, searchEngine, createdAt)
               VALUES ('space-v5', 'Work', NULL, NULL, 'work', 1, 86400000, 'google', '2026-11-27T10:00:00.000Z')`,
            )
            .run();
          const insertV5 = v5Db.prepare(
            `INSERT INTO items (id, spaceId, kind, parentId, position, url, title, customTitle, faviconUrl, pinnedUrl, keepAwake, collapsed, openerItemId, createdAt, lastShownAt, archivedAt, sleepState, ghostPartition)
             VALUES (?, 'space-v5', 'today', NULL, ?, ?, ?, NULL, NULL, NULL, 0, 0, ?, '2026-11-27T10:01:00.000Z', NULL, NULL, NULL, ?)`,
          );
          insertV5.run(
            "itm-v5-ghost-parent",
            0,
            "https://ghost-parent.example.com",
            "Ghost Parent",
            null,
            "ghost-tab-v5",
          );
          insertV5.run(
            "itm-v5-ghost-child",
            1,
            "https://ghost-child.example.com",
            "Ghost Child",
            "itm-v5-ghost-parent",
            null,
          );
          insertV5.run(
            "itm-v5-user-parent",
            2,
            "https://user-parent.example.com",
            "User Parent",
            null,
            null,
          );
          insertV5.run(
            "itm-v5-user-child",
            3,
            "https://user-child.example.com",
            "User Child",
            "itm-v5-user-parent",
            null,
          );
          insertV5.run(
            "itm-v5-closed-parent-child",
            4,
            "https://v5-closed-parent-child.example.com",
            "User Child Of Historical Closed Parent",
            "itm-v5-closed-parent",
            null,
          );
          const insertV5Closed = v5Db.prepare(
            `INSERT INTO closed_items (spaceId, closedAt, snapshot) VALUES ('space-v5', ?, ?)`,
          );
          // Historical pre-upgrade closed_items.snapshot WITHOUT `id`.
          insertV5Closed.run(
            "2026-11-27T10:02:00.000Z",
            JSON.stringify({
              url: "https://v5-closed-parent.example.com",
              title: "Historical Closed Parent",
              customTitle: null,
              faviconUrl: null,
            }),
          );
          insertV5Closed.run(
            "2026-11-27T10:02:30.000Z",
            JSON.stringify({
              url: "https://v5-closed-ghost-child.example.com",
              title: "Closed Ghost Child",
              customTitle: null,
              faviconUrl: null,
              openerItemId: "itm-v5-ghost-parent",
            }),
          );
          v5Db
            .prepare(
              `INSERT INTO windows (id, kind, bounds, maximized, activeSpaceId, activeItemId, sidebarWidth, sidebarCollapsed, panelOpen, panelWidth, panelThread)
               VALUES ('bw-v5', 'browser', NULL, 0, 'space-v5', 'itm-v5-user-parent', 240, 0, 0, 360, NULL)`,
            )
            .run();
        } finally {
          v5Db.close();
        }

        const v6Path = `${dir}/v6.sqlite`;
        const v6Db = new NodeSqlite.DatabaseSync(v6Path);
        try {
          for (const migration of BROWSER_STORE_MIGRATIONS.filter((entry) => entry.version <= 5)) {
            v6Db.exec(migration.sql);
          }
          v6Db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '6')").run();
          v6Db
            .prepare(
              `INSERT INTO spaces (id, name, icon, color, profileId, position, archiveAfterMs, searchEngine, createdAt)
               VALUES ('space-v6', 'Work', NULL, NULL, 'work', 1, 86400000, 'google', '2026-11-27T10:00:00.000Z')`,
            )
            .run();
          const insertV6 = v6Db.prepare(
            `INSERT INTO items (id, spaceId, kind, parentId, position, url, title, customTitle, faviconUrl, pinnedUrl, keepAwake, collapsed, openerItemId, createdAt, lastShownAt, archivedAt, sleepState, ghostPartition)
             VALUES (?, 'space-v6', 'today', NULL, ?, ?, ?, NULL, NULL, NULL, 0, 0, ?, '2026-11-27T10:01:00.000Z', NULL, NULL, NULL, NULL)`,
          );
          // Positive ghost provenance: explicit `ghost-*` opener ID and unpinned agent-linked tab.
          insertV6.run(
            "itm-v6-ghostid-child",
            0,
            "https://v6-ghostid-child.example.com",
            "Ghost ID Child",
            "ghost-already-deleted",
          );
          insertV6.run(
            "itm-v6-agent-today",
            1,
            "https://v6-agent-today.example.com",
            "Unpinned Agent Tab",
            null,
          );
          v6Db
            .prepare(
              `INSERT INTO agent_items (itemId, runId, leaseOwner, navigation, checkpoint, updatedAt)
               VALUES ('itm-v6-agent-today', 'run-v6-tabs', NULL, '[]', NULL, '2026-11-27T10:01:00.000Z')`,
            )
            .run();
          // Ordinary child whose normal parent closed with historical snapshot lacking `id`.
          insertV6.run(
            "itm-v6-closed-parent-child",
            2,
            "https://v6-closed-parent-child.example.com",
            "Normal Child Of Closed Parent",
            "itm-v6-closed-parent",
          );
          v6Db
            .prepare(
              `INSERT INTO closed_items (spaceId, closedAt, snapshot) VALUES ('space-v6', '2026-11-27T10:02:00.000Z', ?)`,
            )
            .run(
              JSON.stringify({
                url: "https://v6-closed-parent.example.com",
                title: "Normal Closed Parent",
                customTitle: null,
                faviconUrl: null,
              }),
            );
          v6Db
            .prepare(
              `INSERT INTO windows (id, kind, bounds, maximized, activeSpaceId, activeItemId, sidebarWidth, sidebarCollapsed, panelOpen, panelWidth, panelThread)
               VALUES ('bw-v6', 'browser', NULL, 0, 'space-v6', 'itm-v6-closed-parent-child', 240, 0, 0, 360, NULL)`,
            )
            .run();
        } finally {
          v6Db.close();
        }

        const makeBackend = () =>
          SlpBrowserTabBackend.of({
            createTab: () => Effect.void,
            closeTab: () => Effect.void,
            navigate: () => Effect.void,
            navigationHistoryFor: () => Effect.succeed(null),
            subscribeTabState: () => Effect.void,
            subscribeOpenLinks: () => Effect.void,
          });

        const v5Deps = Layer.mergeAll(
          Layer.effect(SlpBrowserStore, openForTest({ filePath: v5Path })),
          Layer.succeed(SlpBrowserTabBackend, makeBackend()),
          leaseCheckLayer,
        );
        yield* Effect.gen(function* () {
          const tabs = yield* SlpBrowserTabs;
          const wakeErr = yield* tabs
            .wakeItem("itm-v5-ghost-child" as never, "bw-v5" as BrowserWindowState["id"])
            .pipe(Effect.flip);
          assert.include(wakeErr.message, "quarantined");
          const actErr = yield* tabs
            .activateItem({
              windowId: "bw-v5" as BrowserWindowState["id"],
              itemId: "itm-v5-ghost-child" as never,
            })
            .pipe(Effect.flip);
          assert.include(actErr.message, "quarantined");
          // Reopen skips the quarantined closed child of the V5 ghost parent and restores the normal historical tab.
          const reopened = yield* tabs.reopenClosedItem("bw-v5" as BrowserWindowState["id"]);
          assert.strictEqual(reopened?.url, "https://v5-closed-parent.example.com");
          assert.isNull(yield* tabs.reopenClosedItem("bw-v5" as BrowserWindowState["id"]));
          yield* tabs.wakeItem("itm-v5-user-child" as never, "bw-v5" as BrowserWindowState["id"]);
          assert.isTrue(tabs.isLive("itm-v5-user-child" as never));
          yield* tabs.wakeItem(
            "itm-v5-closed-parent-child" as never,
            "bw-v5" as BrowserWindowState["id"],
          );
          assert.isTrue(tabs.isLive("itm-v5-closed-parent-child" as never));
        }).pipe(
          Effect.provide(
            Layer.mergeAll(v5Deps, SlpBrowserTabsLive.pipe(Layer.provideMerge(v5Deps))),
          ),
        );

        const v6Deps = Layer.mergeAll(
          Layer.effect(SlpBrowserStore, openForTest({ filePath: v6Path })),
          Layer.succeed(SlpBrowserTabBackend, makeBackend()),
          leaseCheckLayer,
        );
        yield* Effect.gen(function* () {
          const tabs = yield* SlpBrowserTabs;
          const wakeErr = yield* tabs
            .wakeItem("itm-v6-ghostid-child" as never, "bw-v6" as BrowserWindowState["id"])
            .pipe(Effect.flip);
          assert.include(wakeErr.message, "quarantined");
          const actErr = yield* tabs
            .activateItem({
              windowId: "bw-v6" as BrowserWindowState["id"],
              itemId: "itm-v6-ghostid-child" as never,
            })
            .pipe(Effect.flip);
          assert.include(actErr.message, "quarantined");
          const agentWakeErr = yield* tabs
            .wakeItem("itm-v6-agent-today" as never, "bw-v6" as BrowserWindowState["id"])
            .pipe(Effect.flip);
          assert.include(agentWakeErr.message, "quarantined");
          yield* tabs.wakeItem(
            "itm-v6-closed-parent-child" as never,
            "bw-v6" as BrowserWindowState["id"],
          );
          assert.isTrue(tabs.isLive("itm-v6-closed-parent-child" as never));
        }).pipe(
          Effect.provide(
            Layer.mergeAll(v6Deps, SlpBrowserTabsLive.pipe(Layer.provideMerge(v6Deps))),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
