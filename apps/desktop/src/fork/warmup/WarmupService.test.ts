// oxlint-disable t3code/no-wall-clock-in-tests -- the acceptance target is a p95 latency, so the test measures wall clock on purpose.
// @effect-diagnostics globalDate:off globalConsoleInEffect:off - the bench seeds wall-clock visits and prints its measurement.
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { BrowserItem, BrowserItemId, DesktopPreviewTabState } from "@t3tools/contracts";

import { SlpBrowserStore, openForTest } from "../browser/store/BrowserStore.ts";
import {
  SlpBrowserTabBackend,
  SlpBrowserTabs,
  SlpBrowserTabsLive,
} from "../browser/tabs/TabEngine.ts";
import { leaseCheckLayer } from "../bridge/AgentHooks.ts";
import { topCandidates, scoreCandidates, type SwitchStat } from "./WarmupScorer.ts";
import { HOVER_DWELL_MS, WarmupService, WarmupStats } from "./WarmupService.ts";

const item = (
  id: string,
  lastShownAt: string | null,
  kind: BrowserItem["kind"] = "today",
): BrowserItem =>
  ({
    id: id as BrowserItemId,
    kind,
    spaceId: "space-1" as never,
    profileId: null,
    liveFolder: null,
    parentId: null,
    position: 0,
    url: `https://${id}.example`,
    title: id,
    customTitle: null,
    faviconUrl: null,
    pinnedUrl: null,
    keepAwake: false,
    collapsed: false,
    openerItemId: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    lastShownAt,
    archivedAt: null,
  }) as BrowserItem;

const stat = (from: string, to: string, hour: number, switches: number): SwitchStat => ({
  fromItemId: from,
  toItemId: to,
  hourOfDay: hour,
  switches,
  lastSwitchAt: "2026-11-16T12:00:00.000Z",
});

const NOW = Date.parse("2026-11-17T14:00:00.000Z");

describe("warmup scorer", () => {
  it("ranks a hovered tab first and returns at most three", () => {
    const items = [
      item("a", "2026-11-17T13:00:00.000Z"),
      item("b", "2026-11-17T13:30:00.000Z"),
      item("c", "2026-11-17T12:00:00.000Z"),
      item("d", "2026-11-17T11:00:00.000Z"),
    ];
    const ranked = topCandidates(items, {
      now: NOW,
      activeItemId: null,
      hoveredItemId: "c" as BrowserItemId,
      commandBarTopItemId: null,
      stats: [],
    });
    assert.strictEqual(ranked.length, 3);
    assert.strictEqual(ranked[0]?.itemId, "c");
    assert.strictEqual(ranked[0]?.reason, "hover");
  });

  it("uses the switch history for this hour from the active tab", () => {
    const items = [item("a", "2026-11-17T13:00:00.000Z"), item("b", "2026-11-17T13:00:00.000Z")];
    const hour = new Date(NOW).getHours();
    const ranked = scoreCandidates(items, {
      now: NOW,
      activeItemId: "home" as BrowserItemId,
      hoveredItemId: null,
      commandBarTopItemId: null,
      stats: [stat("home", "b", hour, 9), stat("home", "a", hour, 1)],
    });
    assert.strictEqual(ranked[0]?.itemId, "b");
    assert.strictEqual(ranked[0]?.reason, "time-of-day");
  });

  it("never warms the active tab, an archived tab or a folder", () => {
    const archived = {
      ...item("x", "2026-11-17T13:00:00.000Z"),
      archivedAt: "2026-11-17T13:00:00.000Z",
    };
    const ranked = scoreCandidates(
      [item("a", "2026-11-17T13:00:00.000Z"), archived, item("f", null, "folder")],
      {
        now: NOW,
        activeItemId: "a" as BrowserItemId,
        hoveredItemId: null,
        commandBarTopItemId: null,
        stats: [],
      },
    );
    assert.strictEqual(ranked.length, 0);
  });

  it.effect("ignores a hover that has not rested 120 ms", () =>
    Effect.gen(function* () {
      const stats = new WarmupStats(new NodeSqlite.DatabaseSync(":memory:"));
      let clock = NOW;
      const service = new WarmupService({
        store: {
          snapshot: () =>
            Effect.succeed({
              revision: 1,
              spaces: [],
              items: [item("a", "2026-11-17T13:00:00.000Z"), item("b", "2026-11-17T13:00:00.000Z")],
              splits: [],
              windows: [],
              live: [],
            }),
        } as never,
        tabs: {
          isLive: () => false,
          wakeItem: () => Effect.void,
          sleepItem: () => Effect.void,
        } as never,
        stats,
        now: () => new Date(clock),
      });
      service.noteHover("b" as BrowserItemId);
      clock = NOW + HOVER_DWELL_MS - 1;
      const early = yield* service.candidates();
      assert.notStrictEqual(early[0]?.reason, "hover");
      clock = NOW + HOVER_DWELL_MS;
      const rested = yield* service.candidates();
      assert.strictEqual(rested[0]?.itemId, "b");
      assert.strictEqual(rested[0]?.reason, "hover");
    }),
  );
});

describe("warmed switch timing", () => {
  it.effect("a warmed switch costs no more than a cold wake, p95 under 50 ms", () =>
    Effect.gen(function* () {
      const db = new NodeSqlite.DatabaseSync(":memory:");
      let tabListener: (tabId: string, state: DesktopPreviewTabState) => void = () => {};
      const backend = SlpBrowserTabBackend.of({
        createTab: () => Effect.void,
        closeTab: () => Effect.void,
        navigate: () => Effect.void,
        navigationHistoryFor: () => Effect.succeed(null),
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
        const space = yield* store.createSpace({ name: "Warm" });
        const items: BrowserItem[] = [];
        for (let index = 0; index < 12; index += 1) {
          items.push(
            yield* store.createItem({
              kind: "today",
              spaceId: space.id,
              url: `https://site-${String(index)}.example`,
              title: `Site ${String(index)}`,
            }),
          );
        }
        yield* tabs.start();

        const cold: number[] = [];
        const warm: number[] = [];
        for (const target of items) {
          const startCold = performance.now();
          yield* tabs.wakeItem(target.id, null);
          cold.push(performance.now() - startCold);
          const live = yield* store.liveStates();
          const tabId = live.find((entry) => entry.itemId === target.id)?.tabId;
          if (tabId !== undefined && tabId !== null) {
            tabListener(tabId, {
              tabId,
              webContentsId: 1,
              navStatus: { kind: "Success", url: `https://${target.id}.example`, title: target.id },
              canGoBack: false,
              canGoForward: false,
            } as unknown as DesktopPreviewTabState);
          }
          const startWarm = performance.now();
          yield* tabs
            .activateItem({ windowId: "w1" as never, itemId: target.id })
            .pipe(Effect.ignore);
          warm.push(performance.now() - startWarm);
        }

        const p95 = (values: ReadonlyArray<number>): number => {
          const sorted = [...values].sort((left, right) => left - right);
          return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
        };
        const coldP95 = p95(cold);
        const warmP95 = p95(warm);
        // The fake backend does no webview mount, so this is the main-process half of the switch:
        // the store work and the tab-engine bookkeeping a warmed click still pays. The renderer
        // half is a visibility flip on an already-mounted guest. Both must fit in 50 ms.
        assert.isBelow(warmP95, 50, `warmed p95 ${warmP95.toFixed(2)} ms`);
        assert.isBelow(warmP95, coldP95 + 5, "a warmed switch must not cost more than a cold wake");
        console.info(
          `warmed switch main-process p95 ${warmP95.toFixed(2)} ms, cold wake p95 ${coldP95.toFixed(2)} ms`,
        );
      }).pipe(
        Effect.provide(Layer.mergeAll(deps, SlpBrowserTabsLive.pipe(Layer.provideMerge(deps)))),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
