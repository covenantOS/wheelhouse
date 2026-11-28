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

const siteToolsStub = Layer.unwrap(
  Effect.gen(function* () {
    const samples = yield* PubSub.unbounded<CapturedBatch>();
    return Layer.succeed(SiteTools, {
      samples,
      registerCaptureCheck: () => Effect.void,
      notifyCaptureChanged: Effect.void,
      registerWatchSource: () => Effect.void,
      extraCaptureCheck: () => Effect.succeed(false),
    } as unknown as SiteTools["Service"]);
  }),
);

const testLayer = hubLayer.pipe(
  Layer.provideMerge(siteToolsStub),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-slp-hubacc-" })),
  Layer.provideMerge(NodeServices.layer),
);

const ALICE = { owner: "thread:alice" as never, threadId: "alice" };
const BOB = { owner: "thread:bob" as never, threadId: "bob" };
const CLIENT = { owner: "client:c1" as never, threadId: "mirror_c1" };

const activity = (
  leases: ReadonlyArray<{ tabId: string; principal: Record<string, string> }>,
  backgroundTabs: ReadonlyArray<{ tabId: string; threadId: string }> = [],
) => ({ leases, backgroundTabs }) as never;

const aliceHoldsTab1 = activity([
  { tabId: "tab_1", principal: { _tag: "Thread", threadId: "alice" } },
]);

const toast = {
  _tag: "Dom",
  tabId: "tab_1" as never,
  selector: ".toast",
  condition: "appears",
} as const;

it.live("subscribing to a tab the caller does not hold is refused", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(aliceHoldsTab1);
    expect(yield* hub.subscribe(BOB, toast, "wake")).toBeNull();
    expect(
      yield* hub.subscribe(
        BOB,
        {
          _tag: "Network",
          tabId: "tab_1" as never,
          pathTemplate: "/v1/x",
          field: null,
          equals: null,
        },
        "wake",
      ),
    ).toBeNull();
    expect(yield* hub.subscribe(ALICE, toast, "wake")).not.toBeNull();
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("a client principal holds its lent tab and its mirror thread's agent tabs", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(
      activity(
        [{ tabId: "tab_1", principal: { _tag: "OutsideClient", clientId: "c1" } }],
        [{ tabId: "tab_2", threadId: "mirror_c1" }],
      ),
    );
    expect(yield* hub.subscribe(CLIENT, toast, "wake")).not.toBeNull();
    expect(
      yield* hub.subscribe(CLIENT, { _tag: "Navigation", tabId: "tab_2" as never }, "wake"),
    ).not.toBeNull();
    expect(yield* hub.subscribe(ALICE, toast, "wake")).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("waiting on another principal's subscription id is refused and delivers nothing", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(aliceHoldsTab1);
    const sub = (yield* hub.subscribe(ALICE, toast, "wake"))!;
    expect(yield* hub.waitFor(BOB.owner, sub.id, 100)).toBeNull();
    expect(yield* hub.unsubscribe(BOB.owner, sub.id)).toBe(false);
    yield* hub.fire({ subscriptionId: sub.id, kind: "dom", tabId: "tab_1", detail: { n: 1 } });
    const mine = yield* hub.waitFor(ALICE.owner, sub.id, 1_000);
    expect(mine?._tag).toBe("Fired");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("revoking the lease stops the subscription and its parked wait", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(aliceHoldsTab1);
    const sub = (yield* hub.subscribe(ALICE, toast, "wake"))!;
    const parked = yield* Effect.forkChild(hub.waitFor(ALICE.owner, sub.id, 60_000));
    yield* Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));
    yield* hub.syncHoldings(
      activity([{ tabId: "tab_1", principal: { _tag: "Thread", threadId: "bob" } }]),
    );
    expect((yield* Fiber.join(parked))?._tag).toBe("Stopped");
    expect(
      yield* hub.fire({ subscriptionId: sub.id, kind: "dom", tabId: "tab_1", detail: { n: 2 } }),
    ).toBe(0);
    expect((yield* hub.waitFor(ALICE.owner, sub.id, 50))?._tag).toBe("Stopped");
    expect(yield* hub.waitFor(BOB.owner, sub.id, 50)).toBeNull();
    expect(yield* hub.subscriptions).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("a download watch on any tab only sees tabs its owner holds", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(aliceHoldsTab1);
    const sub = (yield* hub.subscribe(ALICE, { _tag: "Download", tabId: null }, "wake"))!;
    expect(
      yield* hub.fire({
        subscriptionId: null,
        kind: "download",
        tabId: "tab_bob",
        detail: { file: "x" },
      }),
    ).toBe(0);
    expect(
      yield* hub.fire({
        subscriptionId: null,
        kind: "download",
        tabId: "tab_1",
        detail: { file: "y" },
      }),
    ).toBe(1);
    const result = yield* hub.waitFor(ALICE.owner, sub.id, 500);
    expect(result?._tag === "Fired" && result.detail).toEqual({ file: "y" });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("stopping the owner ends its waits", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(aliceHoldsTab1);
    const sub = (yield* hub.subscribe(ALICE, toast, "wake"))!;
    const parked = yield* Effect.forkChild(hub.waitFor(ALICE.owner, sub.id, 60_000));
    yield* Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));
    yield* hub.stopOwner(ALICE.owner);
    expect((yield* Fiber.join(parked))?._tag).toBe("Stopped");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
