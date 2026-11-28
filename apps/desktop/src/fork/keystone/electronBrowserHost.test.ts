import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type { BrowserItemId, BrowserProfileId, BrowserWindowId, SpaceId } from "@t3tools/contracts";

import { isWheelhouseGhostPartition } from "@t3tools/shared/keystonePolicy";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import {
  createPostNavObserverGuard,
  createTabNetworkTracker,
  makeElectronBrowserHost,
  resolveWheelhousePartition,
} from "./electronBrowserHost.ts";

describe("ElectronBrowserHost adapter for BrowserHostPort", () => {
  it.effect("lists spaces/tabs, resolves partitions, manages ghost tabs, and executes steps", () =>
    Effect.gen(function* () {
      const spaceId = "space-ops" as SpaceId;
      const profileId = "work" as BrowserProfileId;
      const item1 = "item-1" as BrowserItemId;
      const ghostItem = "item-ghost" as BrowserItemId;
      const windowId = "win-1" as BrowserWindowId;

      const items: Array<{
        id: BrowserItemId;
        spaceId: SpaceId | null;
        profileId: BrowserProfileId | null;
        url: string | null;
        title: string;
      }> = [
        {
          id: item1,
          spaceId,
          profileId,
          url: "https://portal.example.com/jobs",
          title: "Jobs",
        },
      ];
      const live: Array<{
        itemId: BrowserItemId;
        tabId: string;
        webContentsId: number | null;
        partition?: string;
        ghost?: boolean;
      }> = [{ itemId: item1, tabId: "slp-item-item-1", webContentsId: 10 }];
      const navigated: Array<{ tabId: string; url: string }> = [];

      const ensurePartitionCalls: string[] = [];
      const createCalls: Array<{
        readonly partition?: string;
        readonly ghost?: boolean;
        readonly url: string;
      }> = [];

      const host = makeElectronBrowserHost({
        getSnapshot: () =>
          Effect.succeed({
            spaces: [{ id: spaceId, name: "Operations", profileId, color: "#334455" }],
            items,
            live,
            windows: [{ id: windowId, activeSpaceId: spaceId, activeItemId: item1 }],
          }),
        ensurePartition: (partition) =>
          Effect.sync(() => {
            ensurePartitionCalls.push(partition);
          }),
        createAndWakeTab: (input) =>
          Effect.sync(() => {
            createCalls.push({
              ...(input.partition !== undefined ? { partition: input.partition } : {}),
              ...(input.ghost !== undefined ? { ghost: input.ghost } : {}),
              url: input.url,
            });
            items.push({
              id: ghostItem,
              spaceId: input.spaceId,
              profileId,
              url: input.url,
              title: input.title ?? input.url,
            });
            live.push({
              itemId: ghostItem,
              tabId: "slp-item-item-ghost",
              webContentsId: 11,
              ...(input.partition !== undefined ? { partition: input.partition } : {}),
              ghost: input.ghost ?? false,
            });
            return { itemId: ghostItem, tabId: "slp-item-item-ghost" };
          }),
        closeItem: (id) =>
          Effect.sync(() => {
            const idx = items.findIndex((entry) => entry.id === id);
            if (idx >= 0) items.splice(idx, 1);
          }),
        navigateTab: (tabId, url) =>
          Effect.sync(() => {
            navigated.push({ tabId, url });
          }),
        executeInTab: (_tabId, script) =>
          Effect.sync(() => {
            if (script.includes("ariaLines")) {
              return {
                url: "https://portal.example.com/jobs",
                title: "Jobs",
                text: "Open Jobs",
                ariaTree: '[e1] button "New job"',
                elements: [
                  {
                    ref: "e1",
                    role: "button",
                    name: "New job",
                    tag: "button",
                    selector: "#new-job",
                  },
                ],
              } as never;
            }
            return {
              ok: true,
              extracted: [{ id: "J-100" }],
              healed: {
                op: "click",
                from: "#old-btn",
                to: "#new-btn",
                how: "other_selector",
                say: "Control moved.",
              },
            } as never;
          }),
      });

      expect(host.engine).toBe("electron");
      expect(resolveWheelhousePartition(profileId)).toEqual({
        profileId,
        partition: "persist:wheelhouse-work",
        persistent: true,
      });
      expect(
        resolveWheelhousePartition(profileId, { ephemeral: true, scopeId: "ghost_100" }),
      ).toEqual({
        profileId,
        partition: "ghost-ghost_100",
        persistent: false,
      });

      const spaces = yield* host.listSpaces();
      expect(spaces).toHaveLength(1);
      expect(spaces[0]?.partition).toBe("persist:wheelhouse-work");

      const active = yield* host.getActiveTab(windowId);
      expect(active?.tabId).toBe("slp-item-item-1");

      const ghost = yield* host.openGhostTab({
        spaceId,
        profileId,
        url: "https://portal.example.com/export",
        title: "Export worker",
        ephemeral: true,
      });
      expect(ghost.ghost).toBe(true);
      expect(ghost.partition.startsWith("ghost-")).toBe(true);
      expect(ghost.partition.startsWith("persist:")).toBe(false);
      expect(isWheelhouseGhostPartition(ghost.partition)).toBe(true);
      expect(ensurePartitionCalls).toEqual([ghost.partition]);
      expect(createCalls).toEqual([
        {
          partition: ghost.partition,
          ghost: true,
          url: "https://portal.example.com/export",
        },
      ]);

      const snapshot = yield* host.captureSnapshot(active!.tabId);
      expect(snapshot.ariaTree).toContain('[e1] button "New job"');

      const gotoResult = yield* host.executeScriptStep(
        active!.tabId,
        { op: "goto", url: "https://portal.example.com/jobs/{{param.job_id}}" },
        { job_id: "42" },
      );
      expect(gotoResult.ok).toBe(true);
      expect(navigated).toEqual([
        { tabId: "slp-item-item-1", url: "https://portal.example.com/jobs/42" },
      ]);

      const extractResult = yield* host.executeScriptStep(
        active!.tabId,
        {
          op: "extract",
          name: "jobs",
          selector: "tr",
          list: true,
          limit: 10,
        },
        {},
      );
      expect(extractResult.ok).toBe(true);
      expect(extractResult.extracted).toEqual([{ id: "J-100" }]);

      yield* host.closeTab(ghost.itemId);
      expect((yield* host.listTabs(spaceId)).map((t) => t.itemId)).toEqual([item1]);
    }),
  );

  it.effect(
    "aborts executeScriptStep fail-closed on pre-execution origin drift, filters pre-recording network, and guards post-nav observer",
    () =>
      Effect.gen(function* () {
        const spaceId = "space-ops" as SpaceId;
        const profileId = "work" as BrowserProfileId;
        const item1 = "item-1" as BrowserItemId;
        const brokenGhostItem = "item-broken-ghost" as BrowserItemId;
        let currentLiveUrl = "https://evil.example.com/phish";
        let executeInTabCalls = 0;
        let capturedScript = "";

        const host = makeElectronBrowserHost({
          getSnapshot: () =>
            Effect.succeed({
              spaces: [{ id: spaceId, name: "Operations", profileId, color: "#334455" }],
              items: [
                {
                  id: item1,
                  spaceId,
                  profileId,
                  url: "https://portal.example.com/jobs",
                  title: "Jobs",
                },
                {
                  id: brokenGhostItem,
                  spaceId,
                  profileId,
                  url: "https://portal.example.com/ephemeral",
                  title: "Ghost without ephemeral partition",
                },
              ],
              live: [
                { itemId: item1, tabId: "slp-item-item-1", webContentsId: 10 },
                {
                  itemId: brokenGhostItem,
                  tabId: "slp-item-item-broken-ghost",
                  webContentsId: 11,
                  ghost: true,
                  partition: "persist:wheelhouse-work",
                },
              ],
              windows: [],
            }),
          createAndWakeTab: () => Effect.succeed({ itemId: item1, tabId: "slp-item-item-1" }),
          closeItem: () => Effect.void,
          navigateTab: () => Effect.void,
          getTabUrl: () => Effect.succeed(currentLiveUrl),
          executeInTab: (_tabId, script) =>
            Effect.sync(() => {
              executeInTabCalls += 1;
              capturedScript = script;
              return { ok: true } as never;
            }),
          readBufferedNetwork: () => [
            {
              id: "pre-rec",
              tabId: "slp-item-item-1",
              url: "https://portal.example.com/api/pre-recording-token",
              method: "GET",
              status: 200,
              contentType: "application/json",
              requestHeaders: {},
              responseHeaders: {},
              bodyKeys: [],
              capturedAt: "2026-11-27T20:00:00.000Z",
            },
            {
              id: "in-rec",
              tabId: "slp-item-item-1",
              url: "https://portal.example.com/api/jobs",
              method: "POST",
              status: 201,
              contentType: "application/json",
              requestHeaders: {},
              responseHeaders: {},
              bodyKeys: ["subject"],
              capturedAt: "2026-11-27T21:00:05.000Z",
            },
          ],
        });

        // 1. Pre-execution expectedOrigin guard aborts BEFORE calling executeInTab when tab drifted.
        const driftedResult = yield* host.executeScriptStep(
          "slp-item-item-1",
          { op: "click", selector: "#confirm" },
          {},
          { expectedOrigin: "https://portal.example.com" },
        );
        expect(driftedResult.ok).toBe(false);
        expect(driftedResult.error).toContain("origin drifted");
        expect(executeInTabCalls).toBe(0);

        // When live tab matches expectedOrigin, execution proceeds and in-page script embeds expectedOrigin check.
        currentLiveUrl = "https://portal.example.com/jobs";
        const okResult = yield* host.executeScriptStep(
          "slp-item-item-1",
          { op: "click", selector: "#confirm" },
          {},
          { expectedOrigin: "https://portal.example.com" },
        );
        expect(okResult.ok).toBe(true);
        expect(executeInTabCalls).toBe(1);
        expect(capturedScript).toContain("https://portal.example.com");
        expect(capturedScript).toContain("document origin mismatch");

        // 2. Ghost tab lacking a valid ghost-* partition is excluded fail-closed rather than falling back to persistent profile.
        const listed = yield* host.listTabs(spaceId);
        expect(listed.map((t) => t.itemId)).toEqual([item1]);

        // 3. captureNetworkEvents filters out entries captured before recording start boundary.
        const filteredNet = yield* host.captureNetworkEvents("slp-item-item-1", {
          sinceMs: Date.parse("2026-11-27T21:00:00.000Z"),
        });
        expect(filteredNet.map((entry) => entry.id)).toEqual(["in-rec"]);

        // 4. Post-nav observer guard checks destination policy BEFORE reinstalling observer and detaches on deny/hard-block.
        let reinstallCount = 0;
        let detachCount = 0;
        const guard = createPostNavObserverGuard({
          shouldObserveNavigation: (url) => Effect.succeed(!url.includes("denied.example.com")),
          reinstallObserver: () => {
            reinstallCount += 1;
          },
          detachObserver: () => {
            detachCount += 1;
          },
        });
        expect(yield* Effect.promise(() => guard("https://portal.example.com/step2"))).toBe(true);
        expect(reinstallCount).toBe(1);
        expect(detachCount).toBe(0);

        // Hard-blocked banking origin immediately detaches and never reinstalls.
        expect(yield* Effect.promise(() => guard("https://secure.chase.com/login"))).toBe(false);
        expect(reinstallCount).toBe(1);
        expect(detachCount).toBe(1);

        // Policy-denied destination detaches on a fresh guard without reinstalling.
        let deniedReinstalls = 0;
        let deniedDetaches = 0;
        const policyGuard = createPostNavObserverGuard({
          shouldObserveNavigation: (url) => Effect.succeed(!url.includes("denied.example.com")),
          reinstallObserver: () => {
            deniedReinstalls += 1;
          },
          detachObserver: () => {
            deniedDetaches += 1;
          },
        });
        expect(
          yield* Effect.promise(() => policyGuard("https://denied.example.com/settings")),
        ).toBe(false);
        expect(deniedReinstalls).toBe(0);
        expect(deniedDetaches).toBe(1);

        // 5. Local goto pre-navigation check aborts BEFORE navigateTab on drifted source origin.
        let gotoNavigateCalls = 0;
        const gotoHost = makeElectronBrowserHost({
          getSnapshot: () => Effect.succeed({ spaces: [], items: [], live: [], windows: [] }),
          createAndWakeTab: () => Effect.succeed({ itemId: item1, tabId: "slp-item-item-1" }),
          closeItem: () => Effect.void,
          navigateTab: () =>
            Effect.sync(() => {
              gotoNavigateCalls += 1;
            }),
          getTabUrl: () => Effect.succeed("https://evil.example.com/phish"),
          executeInTab: () => Effect.succeed({ ok: true } as never),
        });
        const abortedGoto = yield* gotoHost.executeScriptStep(
          "slp-item-item-1",
          { op: "goto", url: "https://portal.example.com/next" },
          {},
          { expectedOrigin: "https://portal.example.com" },
        );
        expect(abortedGoto.ok).toBe(false);
        expect(abortedGoto.error).toContain("Aborted before navigation");
        expect(gotoNavigateCalls).toBe(0);

        const blankDrift = yield* gotoHost.executeScriptStep(
          "slp-item-item-1",
          { op: "goto", url: "https://portal.example.com/next" },
          {},
          { expectedOrigin: "about:blank" },
        );
        expect(blankDrift.ok).toBe(false);
        expect(blankDrift.error).toContain("expected about:blank");
        expect(gotoNavigateCalls).toBe(0);

        // 6. Recording network tracker filters strictly by CDP request-start clock (wallTime / monotonic),
        // rejecting late-arriving pre-recording requests, same-millisecond boundary events, and missing timestamps.
        const tracker = createTabNetworkTracker();
        tracker.startRecording("slp-item-item-1", 2_000);
        // Late-arriving CDP event delivered AFTER startRecording whose actual CDP wallTime was before start.
        tracker.recordRequestWillBeSent({
          wcId: 10,
          requestId: "req-late-pre-recording",
          url: "https://portal.example.com/api/pre-secret",
          method: "GET",
          wallTimeSec: 1.999,
        });
        tracker.recordResponseReceived({
          wcId: 10,
          tabId: "slp-item-item-1",
          requestId: "req-late-pre-recording",
          status: 200,
          capturedAt: DateTime.formatIso(DateTime.makeUnsafe(2_500)),
        });
        // Same-millisecond boundary events (2.000s and 2.0007s vs wallTimeMs=2_000) MUST fail closed.
        tracker.recordRequestWillBeSent({
          wcId: 10,
          requestId: "req-same-ms-exact",
          url: "https://portal.example.com/api/same-ms-exact",
          method: "GET",
          wallTimeSec: 2.0,
        });
        tracker.recordResponseReceived({
          wcId: 10,
          tabId: "slp-item-item-1",
          requestId: "req-same-ms-exact",
          status: 200,
          capturedAt: DateTime.formatIso(DateTime.makeUnsafe(2_510)),
        });
        tracker.recordRequestWillBeSent({
          wcId: 10,
          requestId: "req-same-ms-subms",
          url: "https://portal.example.com/api/same-ms-subms",
          method: "GET",
          wallTimeSec: 2.0007,
        });
        tracker.recordResponseReceived({
          wcId: 10,
          tabId: "slp-item-item-1",
          requestId: "req-same-ms-subms",
          status: 200,
          capturedAt: DateTime.formatIso(DateTime.makeUnsafe(2_520)),
        });
        // Missing / unresolvable CDP timestamp MUST fail closed.
        tracker.recordRequestWillBeSent({
          wcId: 10,
          requestId: "req-missing-clock",
          url: "https://portal.example.com/api/missing-clock",
          method: "GET",
          wallTimeSec: null,
          monotonicSec: null,
        });
        tracker.recordResponseReceived({
          wcId: 10,
          tabId: "slp-item-item-1",
          requestId: "req-missing-clock",
          status: 200,
          capturedAt: DateTime.formatIso(DateTime.makeUnsafe(2_550)),
        });
        // Monotonic-only event against wall-only boundary (incomparable clocks) MUST fail closed.
        tracker.recordRequestWillBeSent({
          wcId: 10,
          requestId: "req-incomparable-clock",
          url: "https://portal.example.com/api/incomparable",
          method: "GET",
          wallTimeSec: null,
          monotonicSec: 999.5,
        });
        tracker.recordResponseReceived({
          wcId: 10,
          tabId: "slp-item-item-1",
          requestId: "req-incomparable-clock",
          status: 200,
          capturedAt: DateTime.formatIso(DateTime.makeUnsafe(2_560)),
        });
        // Response without prior requestWillBeSent also fails closed.
        tracker.recordResponseReceived({
          wcId: 10,
          tabId: "slp-item-item-1",
          requestId: "req-untracked",
          url: "https://portal.example.com/api/untracked",
          status: 200,
          capturedAt: DateTime.formatIso(DateTime.makeUnsafe(2_600)),
        });
        // Request strictly after the recording-start millisecond is captured.
        tracker.recordRequestWillBeSent({
          wcId: 10,
          requestId: "req-after-start",
          url: "https://portal.example.com/api/jobs",
          method: "POST",
          wallTimeSec: 2.001,
        });
        tracker.recordResponseReceived({
          wcId: 10,
          tabId: "slp-item-item-1",
          requestId: "req-after-start",
          status: 201,
          capturedAt: DateTime.formatIso(DateTime.makeUnsafe(2_800)),
        });
        expect(tracker.readBufferedNetwork("slp-item-item-1").map((e) => e.id)).toEqual([
          "req-after-start",
        ]);

        // Monotonic CDP boundary enforces strict > on the same monotonic clock and rejects missing monotonic timestamps.
        tracker.startRecording("slp-item-mono", { monotonicSec: 50.125 });
        for (const candidate of [
          { id: "mono-before", monotonicSec: 50.1249 },
          { id: "mono-equal", monotonicSec: 50.125 },
          { id: "mono-missing", monotonicSec: null },
          { id: "mono-after", monotonicSec: 50.1251 },
        ]) {
          tracker.recordRequestWillBeSent({
            wcId: 20,
            requestId: candidate.id,
            url: `https://portal.example.com/api/${candidate.id}`,
            method: "GET",
            monotonicSec: candidate.monotonicSec,
          });
          tracker.recordResponseReceived({
            wcId: 20,
            tabId: "slp-item-mono",
            requestId: candidate.id,
            status: 200,
            capturedAt: DateTime.formatIso(DateTime.makeUnsafe(3_000)),
          });
        }
        expect(tracker.readBufferedNetwork("slp-item-mono").map((e) => e.id)).toEqual([
          "mono-after",
        ]);

        // 7. Overlapping navigation during async policy await invalidates stale observer reinstall.
        const slowCheck = Deferred.makeUnsafe<boolean>();
        let liveUrlAfterWait = "https://portal.example.com/step1";
        let raceReinstalls = 0;
        let raceDetaches = 0;
        const raceGuard = createPostNavObserverGuard({
          shouldObserveNavigation: (url) =>
            url.includes("step1") ? Deferred.await(slowCheck) : Effect.succeed(false),
          getCurrentUrl: () => liveUrlAfterWait,
          reinstallObserver: () => {
            raceReinstalls += 1;
          },
          detachObserver: () => {
            raceDetaches += 1;
          },
        });
        const firstPromise = raceGuard("https://portal.example.com/step1");
        liveUrlAfterWait = "https://secure.chase.com/login";
        const secondAllowed = yield* Effect.promise(() =>
          raceGuard("https://secure.chase.com/login"),
        );
        Deferred.doneUnsafe(slowCheck, Effect.succeed(true));
        const firstAllowed = yield* Effect.promise(() => firstPromise);
        expect(secondAllowed).toBe(false);
        expect(firstAllowed).toBe(false);
        expect(raceReinstalls).toBe(0);
        expect(raceDetaches).toBe(1);

        // Also fail closed when liveUrl drifts to another origin before reinstall even without second event.
        let driftLiveUrl = "https://portal.example.com/a";
        let driftReinstalls = 0;
        let driftDetaches = 0;
        const urlDriftGuard = createPostNavObserverGuard({
          shouldObserveNavigation: () =>
            Effect.sync(() => {
              driftLiveUrl = "https://evil.example.com/redirected";
              return true;
            }),
          getCurrentUrl: () => driftLiveUrl,
          reinstallObserver: () => {
            driftReinstalls += 1;
          },
          detachObserver: () => {
            driftDetaches += 1;
          },
        });
        expect(yield* Effect.promise(() => urlDriftGuard("https://portal.example.com/a"))).toBe(
          false,
        );
        expect(driftReinstalls).toBe(0);
        expect(driftDetaches).toBe(0);
      }),
  );
});
