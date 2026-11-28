/**
 * Page maps and the workspace view (ARCHITECTURE-W2 2.3): `page_map` folds a tab's AX tree,
 * DOM extract and learned site tools into a ≤1.5k-token map cached per URL pattern; `space_read`
 * reasons over every awake tab in a space (waking at most `SPACE_READ_MAX_WOKEN_TABS` sleepers).
 */
import {
  ActionStepId,
  SPACE_READ_MAX_WOKEN_TABS,
  type AgentAction,
  type EventDelivery,
  type EventSource,
  type EventSubscription,
  type PageMap,
  type PreviewAutomationError,
  type PreviewAutomationSnapshotMetadata,
  type PreviewTabId,
  type SpaceReadInput,
  type SpaceReadResult,
  type WaitEventResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { type AgentCaller, AgentControl } from "../browser/agents/AgentControl.ts";
import { type BrowserToolFailure, browserToolFailure } from "../browser/agents/errors.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { SiteTools } from "../siteTools/SiteTools.ts";

import { callerThreadId } from "../browser/agents/AgentControl.ts";
import {
  buildPageMap,
  mergedRows,
  safeTemplateOf,
  structureHashOf,
  wrappedTemplateOf,
  type PageExtract,
} from "./buildMap.ts";
import { EventHub } from "./EventHub.ts";
import { PAGE_EXTRACT_SOURCE } from "./pageScript.ts";
import type { PerceptionStore } from "./store.ts";
import { untrusted } from "./untrusted.ts";

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const randomId = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");

const agentKeyOf = (caller: AgentCaller) =>
  caller.principal._tag === "Thread"
    ? (`thread:${caller.principal.threadId}` as const)
    : (`client:${caller.principal.clientId}` as const);

export class Perception extends Context.Service<
  Perception,
  {
    readonly pageMap: (
      caller: AgentCaller,
      scope: McpInvocationContext.McpThreadInvocationScope,
      tabId: PreviewTabId,
    ) => Effect.Effect<PageMap, BrowserToolFailure | PreviewAutomationError>;
    readonly spaceRead: (
      caller: AgentCaller,
      scope: McpInvocationContext.McpThreadInvocationScope,
      input: SpaceReadInput,
    ) => Effect.Effect<SpaceReadResult, BrowserToolFailure | PreviewAutomationError>;
    readonly subscribe: (
      caller: AgentCaller,
      input: { readonly source: EventSource; readonly deliver: EventDelivery },
    ) => Effect.Effect<EventSubscription, BrowserToolFailure>;
    readonly waitEvent: (
      caller: AgentCaller,
      input: { readonly subscriptionId: EventSubscription["id"]; readonly timeoutMs: number },
    ) => Effect.Effect<WaitEventResult, BrowserToolFailure>;
    readonly hub: EventHub["Service"];
    readonly store: PerceptionStore;
  }
>()("t3/fork/perception/Perception") {}

const READ_ACTION = (
  caller: AgentCaller,
  toolName: string,
  operation: string,
  requestedAt: number,
): AgentAction => ({
  stepId: ActionStepId.make(`step_${randomId()}`),
  runId: null,
  agent: agentKeyOf(caller),
  toolName,
  operation,
  target: { _tag: "None" },
  risk: "read",
  reversibility: "reversible",
  argsRedacted: {},
  preview: null,
  declaredOrigins: [],
  requestedAt: iso(requestedAt) as never,
});

const make = Effect.gen(function* () {
  const hub = yield* EventHub;
  const store = hub.store;
  const siteTools = yield* SiteTools;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pipeline = yield* ActionPipeline;
  const control = yield* AgentControl;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;

  const manualFor = Effect.fn("Perception.manualFor")(function* (origin: string) {
    const file = path.join(
      config.stateDir,
      "slp-browser",
      "manuals",
      `${new URL(origin).hostname}.md`,
    );
    const exists = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return null;
    const text = yield* fs
      .readFileString(file)
      .pipe(Effect.orElseSucceed(() => null as string | null));
    return text === null ? null : text.slice(0, 8_000);
  });

  const evaluateExtract = Effect.fn("Perception.evaluateExtract")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId,
  ) {
    return yield* broker.invoke<PageExtract | null>({
      scope,
      operation: "evaluate",
      input: { expression: `(${PAGE_EXTRACT_SOURCE})()`, returnByValue: true },
      tabId,
      timeoutMs: 20_000,
    });
  });

  const snapshotMetadata = Effect.fn("Perception.snapshotMetadata")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId,
  ) {
    return yield* broker.invoke<PreviewAutomationSnapshotMetadata>({
      scope,
      operation: "snapshot",
      input: { pixelsRequired: false },
      tabId,
      timeoutMs: 30_000,
    });
  });

  const statusOf = Effect.fn("Perception.statusOf")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId,
  ) {
    return yield* broker.invoke<{
      readonly url: string | null;
      readonly title: string | null;
      readonly loading: boolean;
    }>({ scope, operation: "status", input: {}, tabId, timeoutMs: 10_000 });
  });

  /**
   * The cached-map lookup key before the expensive snapshot: template + DOM signature +
   * table/form headers. The structureHash in the map is the same key.
   */
  const mapForTab = Effect.fn("Perception.mapForTab")(function* (
    caller: AgentCaller,
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId,
  ) {
    const requestedAt = yield* Clock.currentTimeMillis;
    return yield* pipeline.run(
      caller,
      {
        ...READ_ACTION(caller, "page_map", "snapshot", requestedAt),
        target: { _tag: "Tab", tabId, origin: null },
      },
      () =>
        Effect.gen(function* () {
          const status = yield* statusOf(scope, tabId);
          const url = status.url ?? "about:blank";
          const origin = url.startsWith("http") ? new URL(url).origin : null;
          const extract = yield* evaluateExtract(scope, tabId).pipe(
            Effect.orElseSucceed(() => null),
          );
          const fallback: PageExtract = {
            kind: {},
            entities: [],
            tables: [],
            forms: [],
            pagination: null,
            signedIn: null,
            meta: { description: null, ogType: null, siteName: null },
            signature: "",
            navLinks: 0,
            searchBoxes: 0,
            headingText: "",
            listItems: 0,
          };
          const facts = extract ?? fallback;
          const endpoints =
            origin === null
              ? []
              : yield* siteTools.list(origin).pipe(Effect.orElseSucceed(() => []));
          const toolIds = endpoints.map((endpoint) => endpoint.id as string);
          const template = safeTemplateOf(url);
          const preHash = structureHashOf({
            template,
            signature: facts.signature,
            tables: facts.tables,
            forms: facts.forms,
          });
          const cached = yield* store
            .getMap(wrappedTemplateOf(url), preHash)
            .pipe(Effect.orElseSucceed(() => null as PageMap | null));
          if (cached !== null && toolIds.every((id) => cached.siteTools.includes(id as never)))
            return buildPageMap({
              url,
              title: status.title ?? "",
              accessibilityTree: "",
              extract: facts,
              siteToolIds: toolIds,
              manualExcerpt: origin === null ? null : yield* manualFor(origin),
              builtAt: iso(yield* Clock.currentTimeMillis),
              cachedActions: cached.actions,
            });
          const snapshot = yield* snapshotMetadata(scope, tabId);
          const manual = origin === null ? null : yield* manualFor(origin);
          const map = buildPageMap({
            url: snapshot.url ?? url,
            title: snapshot.title ?? status.title ?? "",
            accessibilityTree:
              typeof snapshot.accessibilityTree === "string" ? snapshot.accessibilityTree : "",
            extract: facts,
            siteToolIds: toolIds,
            manualExcerpt: manual,
            builtAt: iso(yield* Clock.currentTimeMillis),
          });
          yield* store.putMap(map).pipe(Effect.ignore);
          return map;
        }),
    );
  });

  const pageMap: Perception["Service"]["pageMap"] = (caller, scope, tabId) =>
    mapForTab(caller, scope, tabId);

  const spaceRead: Perception["Service"]["spaceRead"] = Effect.fn("Perception.spaceRead")(
    function* (caller, scope, input) {
      const requestedAt = yield* Clock.currentTimeMillis;
      return yield* pipeline.run(
        caller,
        READ_ACTION(caller, "space_read", "snapshot", requestedAt),
        () =>
          Effect.gen(function* () {
            const tabs = yield* control.tabs(
              caller,
              input.space === null ? {} : { spaceId: input.space },
            );
            const items =
              input.space === null
                ? tabs.items
                : tabs.items.filter((item) => item.spaceId === input.space);
            const awake: { tabId: PreviewTabId; map: PageMap }[] = [];
            const sleeping: SpaceReadResult["sleeping"][number][] = [];
            const wakeBudget = Math.min(input.wake, SPACE_READ_MAX_WOKEN_TABS);
            let woken = 0;
            const sleepingHeld: (typeof items)[number][] = [];
            for (const item of items) {
              if (item.awake && item.leasedToCaller && item.tabId !== undefined) {
                const map = yield* mapForTab(caller, scope, item.tabId).pipe(Effect.option);
                if (Option.isSome(map)) awake.push({ tabId: item.tabId, map: map.value });
                continue;
              }
              if (!item.awake && woken < wakeBudget && item.spaceId !== null) {
                sleepingHeld.push(item);
                continue;
              }
              sleeping.push({ title: untrusted(item.title, 240) as never, origin: item.origin });
            }
            for (const item of sleepingHeld.slice(0, wakeBudget)) {
              const lease = yield* control
                .requestTab(caller, {
                  item: item.itemId,
                  mode: "read",
                  reason: "space_read wants to wake and read this tab.",
                })
                .pipe(Effect.option);
              if (Option.isNone(lease)) {
                sleeping.push({ title: untrusted(item.title, 240) as never, origin: item.origin });
                continue;
              }
              woken += 1;
              const map = yield* mapForTab(caller, scope, lease.value.tabId).pipe(Effect.option);
              if (Option.isSome(map)) awake.push({ tabId: lease.value.tabId, map: map.value });
            }
            for (const item of sleepingHeld.slice(wakeBudget))
              sleeping.push({ title: untrusted(item.title, 240) as never, origin: item.origin });
            return {
              awake,
              sleeping,
              merged: mergedRows(awake, input.question),
            } satisfies SpaceReadResult;
          }),
      );
    },
  );

  const syncHoldings = control.activity.pipe(Effect.flatMap(hub.syncHoldings));

  const subscribe: Perception["Service"]["subscribe"] = Effect.fn("Perception.subscribe")(
    function* (caller, input) {
      const requestedAt = yield* Clock.currentTimeMillis;
      const source = input.source;
      const sourceTab =
        "tabId" in source && source.tabId !== null ? (source.tabId as PreviewTabId) : null;
      return yield* pipeline.run(
        caller,
        {
          ...READ_ACTION(caller, "subscribe", "subscribe", requestedAt),
          target:
            sourceTab === null ? { _tag: "None" } : { _tag: "Tab", tabId: sourceTab, origin: null },
        },
        () =>
          Effect.gen(function* () {
            yield* syncHoldings;
            const subscription = yield* hub
              .subscribe(
                { owner: agentKeyOf(caller), threadId: String(callerThreadId(caller.principal)) },
                source,
                input.deliver,
              )
              .pipe(
                Effect.mapError((error) =>
                  browserToolFailure(
                    "browser_unavailable",
                    `Could not subscribe: ${String(error)}`,
                  ),
                ),
              );
            if (subscription === null)
              return yield* browserToolFailure(
                "not_lent_to_caller",
                "You can only watch a tab you hold; ask for it with browser_request_tab first.",
              );
            return subscription;
          }),
      );
    },
  );

  const waitEvent: Perception["Service"]["waitEvent"] = Effect.fn("Perception.waitEvent")(
    function* (caller, input) {
      const requestedAt = yield* Clock.currentTimeMillis;
      return yield* pipeline.run(
        caller,
        { ...READ_ACTION(caller, "wait_event", "waitFor", requestedAt) },
        () =>
          Effect.gen(function* () {
            const result = yield* hub.waitFor(
              agentKeyOf(caller),
              input.subscriptionId,
              Math.min(input.timeoutMs, 600_000),
            );
            if (result === null)
              return yield* browserToolFailure(
                "invalid_request",
                "No subscription with that id belongs to you. Call subscribe first.",
              );
            return result;
          }),
      );
    },
  );

  yield* syncHoldings.pipe(Effect.ignore);

  yield* Stream.runForEach(control.desktopEvents, (event) =>
    event._tag === "Activity" ? hub.syncHoldings(event.activity) : Effect.void,
  ).pipe(Effect.forkScoped);

  return Perception.of({ pageMap, spaceRead, subscribe, waitEvent, hub, store });
});

export const layer = Layer.effect(Perception, make);
