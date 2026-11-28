import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import { SPACE_READ_MAX_WOKEN_TABS } from "@t3tools/contracts";

import * as ServerConfig from "../../config.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl, type AgentCaller } from "../browser/agents/AgentControl.ts";
import type { CapturedBatch } from "../siteTools/samples.ts";
import { SiteTools } from "../siteTools/SiteTools.ts";
import type { PageExtract } from "./buildMap.ts";
import { layer as hubLayer } from "./EventHub.ts";
import { layer as perceptionLayer, Perception } from "./Perception.ts";

const caller: AgentCaller = {
  principal: { _tag: "Thread", threadId: "thr_1" },
} as unknown as AgentCaller;

const extract = (price: string): PageExtract => ({
  kind: { detail: 4 },
  entities: [
    {
      type: "Product",
      name: "Widget",
      source: "schema.org",
      fields: { price, priceCurrency: "USD", rating: "4.2" },
    },
  ],
  tables: [],
  forms: [],
  pagination: null,
  signedIn: true,
  meta: { description: null, ogType: "product", siteName: "Shop" },
  signature: "main,article",
  navLinks: 4,
  searchBoxes: 1,
  headingText: "Widget",
  listItems: 0,
});

const brokerFor = (pages: Readonly<Record<string, string>>) =>
  Layer.succeed(PreviewAutomationBroker.PreviewAutomationBroker, {
    invoke: (input: { operation: string; tabId?: string }) => {
      const url = `https://shop.example.com/products/${input.tabId ?? "tab"}`;
      if (input.operation === "status")
        return Effect.succeed({ url, title: "Widget page", loading: false });
      if (input.operation === "evaluate")
        return Effect.succeed(extract(pages[input.tabId ?? "tab"] ?? "0"));
      if (input.operation === "snapshot")
        return Effect.succeed({ url, title: "Widget page", accessibilityTree: "" });
      return Effect.succeed(null);
    },
  } as unknown as PreviewAutomationBroker.PreviewAutomationBroker["Service"]);

const pipelineStub = Layer.succeed(ActionPipeline, {
  run: (_caller: unknown, _action: unknown, execute: (a: unknown, b: unknown) => unknown) =>
    execute({}, {}),
} as unknown as ActionPipeline["Service"]);

const controlFor = (items: ReadonlyArray<Record<string, unknown>>, wakes: Map<string, string>) =>
  Layer.succeed(AgentControl, {
    tabs: () => Effect.succeed({ spaces: [], profiles: [], items, current: null }),
    requestTab: (_caller: unknown, input: { item: string }) =>
      Effect.succeed({
        leaseId: `lease_${input.item}`,
        itemId: input.item,
        tabId: wakes.get(input.item)!,
        mode: "read",
      }),
    activity: Effect.succeed({ leases: [], backgroundTabs: [] }),
    desktopEvents: Stream.empty,
  } as unknown as AgentControl["Service"]);

const siteToolsStub = Layer.unwrap(
  Effect.gen(function* () {
    const samples = yield* PubSub.unbounded<CapturedBatch>();
    return Layer.succeed(SiteTools, {
      samples,
      list: () => Effect.succeed([]),
      registerCaptureCheck: () => Effect.void,
      notifyCaptureChanged: Effect.void,
      registerWatchSource: () => Effect.void,
      extraCaptureCheck: () => Effect.succeed(false),
    } as unknown as SiteTools["Service"]);
  }),
);

const sleeping = (n: number, space = "space_1") =>
  Array.from({ length: n }, (_, i) => ({
    itemId: `item_${i}`,
    spaceId: space,
    kind: "tab",
    title: `Sleeping ${i}`,
    origin: "https://shop.example.com",
    awake: false,
    shown: false,
    archived: false,
    leasedBy: null,
    leasedToCaller: false,
  }));

const harness = (
  items: ReadonlyArray<Record<string, unknown>>,
  wakes: Map<string, string>,
  pages: Record<string, string>,
) =>
  perceptionLayer.pipe(
    Layer.provideMerge(hubLayer.pipe(Layer.provideMerge(siteToolsStub))),
    Layer.provideMerge(brokerFor(pages)),
    Layer.provideMerge(pipelineStub),
    Layer.provideMerge(controlFor(items, wakes)),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-slp-perc-" })),
    Layer.provideMerge(NodeServices.layer),
  );

it.live("space_read wakes sleeping tabs, merges the asked field, respects the wake cap", () =>
  Effect.gen(function* () {
    const perception = yield* Perception;
    const result = yield* perception.spaceRead(caller, {} as never, {
      space: "space_1" as never,
      question: "compare price",
      wake: 6,
    });
    expect(result.awake).toHaveLength(SPACE_READ_MAX_WOKEN_TABS);
    expect(result.sleeping).toHaveLength(2);
    expect(result.merged.length).toBeGreaterThanOrEqual(SPACE_READ_MAX_WOKEN_TABS);
    const prices = result.merged.map((row) => row["\u27e6price\u27e7"]).filter(Boolean);
    expect(prices).toEqual(expect.arrayContaining(["\u27e610.00\u27e7", "\u27e615.00\u27e7"]));
    expect(result.sleeping.every((tab) => tab.title.startsWith("\u27e6"))).toBe(true);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      harness(
        sleeping(8),
        new Map(
          Array.from({ length: SPACE_READ_MAX_WOKEN_TABS }, (_, i) => [`item_${i}`, `tab_${i}`]),
        ),
        Object.fromEntries(
          Array.from({ length: SPACE_READ_MAX_WOKEN_TABS }, (_, i) => [`tab_${i}`, `${10 + i}.00`]),
        ),
      ),
    ),
  ),
);

it.live("subscribe refuses a tab the caller does not hold; wait_event refuses unknown ids", () =>
  Effect.gen(function* () {
    const perception = yield* Perception;
    const refused = yield* perception
      .subscribe(caller, {
        source: { _tag: "Dom", tabId: "tab_9" as never, selector: ".x", condition: "appears" },
        deliver: "wake",
      })
      .pipe(Effect.flip);
    expect(refused.code).toBe("not_lent_to_caller");
    const unknown = yield* perception
      .waitEvent(caller, { subscriptionId: "sub_someone_else" as never, timeoutMs: 10 })
      .pipe(Effect.flip);
    expect(unknown.code).toBe("invalid_request");
  }).pipe(Effect.scoped, Effect.provide(harness([], new Map(), {}))),
);
