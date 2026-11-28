import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";

import * as ServerConfig from "../../config.ts";
import type { CapturedBatch } from "../siteTools/samples.ts";
import { SiteTools } from "../siteTools/SiteTools.ts";
import { layer as hubLayer, EventHub } from "./EventHub.ts";

let publishBatch: ((batch: CapturedBatch) => Effect.Effect<boolean>) | null = null;

const siteToolsStub = Layer.unwrap(
  Effect.gen(function* () {
    const samples = yield* PubSub.unbounded<CapturedBatch>();
    publishBatch = (batch) => PubSub.publish(samples, batch);
    return Layer.succeed(SiteTools, {
      samples,
      registerCaptureCheck: () => Effect.void,
      notifyCaptureChanged: Effect.void,
      registerWatchSource: () => Effect.void,
      extraCaptureCheck: () => Effect.succeed(false),
    } as unknown as SiteTools["Service"]);
  }),
);

const heldBy = (threadId: string, ...tabIds: string[]) =>
  ({
    leases: [],
    backgroundTabs: tabIds.map((tabId) => ({ tabId, threadId })),
  }) as never;

const holder = (threadId: string) => ({ owner: `thread:${threadId}` as never, threadId });

const subscribeOrFail = (
  hub: EventHub["Service"],
  ...args: Parameters<EventHub["Service"]["subscribe"]>
) => hub.subscribe(...args).pipe(Effect.map((sub) => sub!));

const waitOn = (hub: EventHub["Service"], ...args: Parameters<EventHub["Service"]["waitFor"]>) =>
  hub.waitFor(...args).pipe(Effect.map((result) => result ?? ({ _tag: "Stopped" } as const)));

const testLayer = hubLayer.pipe(
  Layer.provideMerge(siteToolsStub),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-slp-hubdel-" })),
  Layer.provideMerge(NodeServices.layer),
);

const domEvent = (subscriptionId: string, n: number) => ({
  subscriptionId: subscriptionId as never,
  kind: "dom" as const,
  tabId: "tab_1",
  detail: { n },
});

it.live("an event that wakes a waiter is not delivered again to the next wait", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const sub = yield* subscribeOrFail(
      hub,
      holder("t1"),
      { _tag: "Dom", tabId: "tab_1" as never, selector: ".toast", condition: "appears" },
      "wake",
    );
    const parked = yield* Effect.forkChild(waitOn(hub, sub.owner, sub.id, 5_000));
    yield* Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));
    yield* hub.fire(domEvent(sub.id, 1));
    expect((yield* Fiber.join(parked))._tag).toBe("Fired");
    expect((yield* waitOn(hub, sub.owner, sub.id, 150))._tag).toBe("TimedOut");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("an event fired before the wait is delivered once, to that wait", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const sub = yield* subscribeOrFail(
      hub,
      holder("t1"),
      { _tag: "Dom", tabId: "tab_1" as never, selector: ".toast", condition: "appears" },
      "wake",
    );
    yield* hub.fire(domEvent(sub.id, 7));
    const first = yield* waitOn(hub, sub.owner, sub.id, 1_000);
    expect(first._tag === "Fired" && (first.detail as { n: number }).n).toBe(7);
    expect((yield* waitOn(hub, sub.owner, sub.id, 150))._tag).toBe("TimedOut");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("racing fires and waits deliver every event exactly once", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const sub = yield* subscribeOrFail(
      hub,
      holder("t1"),
      { _tag: "Dom", tabId: "tab_1" as never, selector: ".toast", condition: "appears" },
      "wake",
    );
    const COUNT = 60;
    const waits = yield* Effect.forkChild(
      Effect.forEach(
        Array.from({ length: COUNT }, (_, index) => index),
        () => waitOn(hub, sub.owner, sub.id, 3_000).pipe(Effect.tap(() => Effect.yieldNow)),
        { concurrency: 4 },
      ),
    );
    yield* Effect.forEach(
      Array.from({ length: COUNT }, (_, index) => index),
      (n) => hub.fire(domEvent(sub.id, n)).pipe(Effect.andThen(Effect.yieldNow)),
      { discard: true },
    );
    const results = yield* Fiber.join(waits);
    const seen = results.map((result) =>
      result._tag === "Fired" ? (result.detail as { n: number }).n : -1,
    );
    expect(seen.filter((n) => n === -1)).toEqual([]);
    expect(new Set(seen).size).toBe(COUNT);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("a subscription that overflows its buffer hands the waiter an overflow event first", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const sub = yield* subscribeOrFail(
      hub,
      holder("t1"),
      { _tag: "Dom", tabId: "tab_1" as never, selector: ".toast", condition: "appears" },
      "wake",
    );
    for (let n = 0; n < 70; n++) yield* hub.fire(domEvent(sub.id, n));
    const first = yield* waitOn(hub, sub.owner, sub.id, 1_000);
    expect(first._tag).toBe("Fired");
    expect(first._tag === "Fired" && first.detail).toEqual({
      overflow: { dropped: 6, where: "subscription" },
    });
    const next = yield* waitOn(hub, sub.owner, sub.id, 1_000);
    expect(next._tag === "Fired" && (next.detail as { n: number }).n).toBe(6);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("captured exchanges the tap dropped reach a network waiter as an overflow event", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const sub = yield* subscribeOrFail(
      hub,
      holder("t1"),
      {
        _tag: "Network",
        tabId: "tab_1" as never,
        pathTemplate: "/v1/items" as never,
        field: "status",
        equals: "won",
      },
      "wake",
    );
    yield* Effect.yieldNow.pipe(Effect.repeat({ times: 5 }));
    yield* publishBatch!({
      origin: "https://app.example.com" as never,
      tabId: "tab_1",
      samples: [],
      dropped: 12,
    } as CapturedBatch);
    const result = yield* waitOn(hub, sub.owner, sub.id, 2_000);
    expect(result._tag === "Fired" && result.detail).toEqual({
      overflow: { dropped: 12, where: "capture" },
    });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("overflow between waits never starves buffered events", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const sub = yield* subscribeOrFail(
      hub,
      holder("t1"),
      { _tag: "Dom", tabId: "tab_1" as never, selector: ".toast", condition: "appears" },
      "wake",
    );
    let n = 0;
    const delivered: Array<unknown> = [];
    for (let round = 0; round < 4; round++) {
      for (let burst = 0; burst < 70; burst++) yield* hub.fire(domEvent(sub.id, n++));
      const result = yield* waitOn(hub, sub.owner, sub.id, 1_000);
      delivered.push(result._tag === "Fired" ? result.detail : result._tag);
    }
    const buffered = delivered.filter(
      (detail) => typeof detail === "object" && detail !== null && "n" in detail,
    );
    expect(buffered.length).toBeGreaterThanOrEqual(2);
    expect(delivered[0]).toEqual({ overflow: { dropped: 6, where: "subscription" } });
    expect(delivered[1]).toHaveProperty("n");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("capture overflow coalesces into one pending notice instead of taking buffer slots", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const sub = yield* subscribeOrFail(
      hub,
      holder("t1"),
      {
        _tag: "Network",
        tabId: "tab_1" as never,
        pathTemplate: "/v1/items" as never,
        field: "status",
        equals: "won",
      },
      "wake",
    );
    for (let batch = 0; batch < 3; batch++)
      yield* hub.ingestSamples({
        origin: "https://app.example.com" as never,
        tabId: "tab_1",
        samples: [],
        dropped: 4,
      } as CapturedBatch);
    const first = yield* waitOn(hub, sub.owner, sub.id, 1_000);
    expect(first._tag === "Fired" && first.detail).toEqual({
      overflow: { dropped: 12, where: "capture" },
    });
    const second = yield* waitOn(hub, sub.owner, sub.id, 50);
    expect(second._tag).toBe("TimedOut");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
