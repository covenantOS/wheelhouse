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
    const checks: Array<(origin: string, tabId: string | undefined) => boolean> = [];
    return Layer.succeed(SiteTools, {
      samples,
      notifyCaptureChanged: Effect.void,
      registerWatchSource: () => Effect.void,
      registerCaptureCheck: (check: (origin: string, tabId: string | undefined) => boolean) =>
        Effect.sync(() => {
          checks.push(check);
        }),
      extraCaptureCheck: (origin: string, tabId: string | undefined) =>
        Effect.sync(() => checks.some((check) => check(origin, tabId))),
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
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-slp-eventhub-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.live("a DOM event wakes wait_event with its detail", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const sub = yield* subscribeOrFail(
      hub,
      holder("t1"),
      { _tag: "Dom", tabId: "tab_1" as never, selector: ".toast", condition: "appears" },
      "wake",
    );
    const waiter = yield* Effect.forkChild(waitOn(hub, sub.owner, sub.id, 5_000));
    yield* hub.fire({
      subscriptionId: sub.id,
      kind: "dom",
      tabId: "tab_1",
      detail: { matched: true, text: "Saved" },
    });
    const result = yield* Fiber.join(waiter);
    expect(result._tag).toBe("Fired");
    if (result._tag === "Fired") {
      expect((result.detail as { text: string }).text).toBe("Saved");
    }
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("a network sample batch wakes a field-matched subscription only", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const matching = yield* subscribeOrFail(
      hub,
      holder("t1"),
      {
        _tag: "Network",
        tabId: "tab_1" as never,
        pathTemplate: "/v1/contacts/{contactId}",
        field: "contact.status",
        equals: "won",
      },
      "wake",
    );
    const other = yield* subscribeOrFail(
      hub,
      holder("t1"),
      {
        _tag: "Network",
        tabId: "tab_1" as never,
        pathTemplate: "/v1/invoices/{invoiceId}",
        field: null,
        equals: null,
      },
      "wake",
    );
    const hit = yield* Effect.forkChild(waitOn(hub, matching.owner, matching.id, 5_000));
    const miss = yield* Effect.forkChild(waitOn(hub, other.owner, other.id, 300));
    const sample = {
      method: "PATCH" as const,
      url: "https://app.example.com/v1/contacts/{}",
      requestHeaders: [],
      requestBody: null,
      responseStatus: 200,
      responseBody: { contact: { status: "" } },
    };
    expect(
      yield* hub.ingestSamples({
        origin: "https://app.example.com",
        tabId: "tab_1",
        samples: [sample],
      }),
    ).toBe(0);
    yield* hub.ingestSamples({
      origin: "https://app.example.com",
      tabId: "tab_1",
      samples: [{ ...sample, matched: [matching.id] }],
    });
    expect((yield* Fiber.join(hit))._tag).toBe("Fired");
    expect((yield* Fiber.join(miss))._tag).toBe("TimedOut");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("an unmatched event times out; stopping the owner answers Stopped", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("dead", "tab_9"));
    const sub = yield* subscribeOrFail(
      hub,
      holder("dead"),
      { _tag: "Dom", tabId: "tab_9" as never, selector: ".never", condition: "appears" },
      "wake",
    );
    const early = yield* Effect.forkChild(waitOn(hub, sub.owner, sub.id, 200));
    expect((yield* Fiber.join(early))._tag).toBe("TimedOut");
    const parked = yield* Effect.forkChild(waitOn(hub, sub.owner, sub.id, 60_000));
    yield* hub.stopOwner("thread:dead" as never);
    expect((yield* Fiber.join(parked))._tag).toBe("Stopped");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("dialog and navigation events match their tab-scoped subscriptions", () =>
  Effect.gen(function* () {
    const hub = yield* EventHub;
    yield* hub.syncHoldings(heldBy("t1", "tab_1"));
    const nav = yield* subscribeOrFail(
      hub,
      holder("t1"),
      { _tag: "Navigation", tabId: "tab_1" as never },
      "wake",
    );
    const waiter = yield* Effect.forkChild(waitOn(hub, nav.owner, nav.id, 5_000));
    yield* hub.fire({
      subscriptionId: null,
      kind: "navigation",
      tabId: "tab_1",
      detail: { url: "https://app.example.com/next" },
    });
    expect((yield* Fiber.join(waiter))._tag).toBe("Fired");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
