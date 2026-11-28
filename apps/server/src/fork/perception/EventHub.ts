/**
 * Event subscriptions: `wait_event` parks until a matching event, a timeout or the owner's Stop.
 * Loss is never silent and never starves: overflow and tap drops coalesce into one pending
 * `{ overflow: { dropped, where } }` notice that takes no buffer slot, and after a notice the next
 * wait gets a buffered event if one is queued.
 */
import {
  EventSubscriptionId,
  type AgentActivitySnapshot,
  type AgentKey,
  type EventDelivery,
  type EventSource,
  type EventSubscription,
  type JsonValue,
  type WaitEventResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import type { SqlError } from "effect/sql/SqlError";

import { areaDatabasePath } from "../areaDatabase.ts";
import { fieldAt } from "../siteTools/jsonSchema.ts";
import { matchTemplate } from "../siteTools/pathTemplate.ts";
import type { CapturedBatch } from "../siteTools/samples.ts";
import { SiteTools } from "../siteTools/SiteTools.ts";
import { openPerceptionStore, type PerceptionStore } from "./store.ts";

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const randomId = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");

/** One delivered event: what fired, its detail and when. */
export interface HubEvent {
  readonly subscriptionId: EventSubscriptionId | null;
  readonly kind:
    | "dom"
    | "network"
    | "formError"
    | "download"
    | "dialog"
    | "navigation"
    | "appEvent"
    | "mail"
    | "overflow";
  readonly tabId: string | null;
  readonly detail: JsonValue;
  readonly at: string;
  /** Network: subscriptions whose `equals` predicate the tap evaluated true next to the values. */
  readonly matched?: ReadonlyArray<string> | undefined;
}

interface Waiter {
  readonly deferred: Deferred.Deferred<WaitEventResult>;
  delivered: HubEvent | null;
}

/** Who may watch a subscription's tab: the lease principal or the thread owning the tab. */
export interface SubscriptionHolder {
  readonly owner: AgentKey;
  readonly threadId: string;
}

export class EventHub extends Context.Service<
  EventHub,
  {
    /** Null when the source names a tab this holder does not hold right now. */
    readonly subscribe: (
      holder: SubscriptionHolder,
      source: EventSource,
      deliver: EventDelivery,
    ) => Effect.Effect<EventSubscription | null, SqlError>;
    /** False when the subscription is not this owner's. */
    readonly unsubscribe: (
      owner: AgentKey,
      id: EventSubscriptionId,
    ) => Effect.Effect<boolean, SqlError>;
    /** Null when the subscription does not exist or belongs to another owner. */
    readonly waitFor: (
      owner: AgentKey,
      subscriptionId: EventSubscriptionId,
      timeoutMs: number,
    ) => Effect.Effect<WaitEventResult | null>;
    /** Fires any matching waiters; safe to call with partial, already-redacted details. */
    readonly fire: (
      event: Omit<HubEvent, "at"> & { readonly at?: string },
    ) => Effect.Effect<number>;
    /** A network batch feeds Network subscriptions (template, field presence, tap-evaluated equals). */
    readonly ingestSamples: (batch: CapturedBatch) => Effect.Effect<number>;
    /** True when this tab has a live DOM/FormError/Network subscription (drives tap installs). */
    readonly hasWatchFor: (tabId: string | undefined) => boolean;
    readonly domSubscriptions: Effect.Effect<ReadonlyArray<EventSubscription>>;
    readonly networkSubscriptions: Effect.Effect<ReadonlyArray<EventSubscription>>;
    /** Marks every subscription of an owner ended; waiters resolve `Stopped`. */
    readonly stopOwner: (owner: AgentKey) => Effect.Effect<number>;
    /**
     * The current leases and agent tabs. Subscriptions whose holder no longer holds their tab end
     * (waiters resolve `Stopped`); deliveries are checked against the latest snapshot.
     */
    readonly syncHoldings: (activity: AgentActivitySnapshot) => Effect.Effect<number>;
    readonly subscriptions: Effect.Effect<ReadonlyArray<EventSubscription>>;
    readonly store: PerceptionStore;
  }
>()("t3/fork/perception/EventHub") {}

interface ActiveSub {
  readonly subscription: EventSubscription;
  readonly holderThreadId: string;
  stopped: boolean;
}

const RECENT_PER_SUBSCRIPTION = 64;
const ENDED_REMEMBERED = 1_024;

const tabOf = (source: EventSource): string | null | undefined => {
  switch (source._tag) {
    case "Dom":
    case "Network":
    case "FormError":
    case "Dialog":
    case "Navigation":
      return source.tabId;
    case "Download":
      return source.tabId;
    case "AppEvent":
    case "Mail":
      return undefined;
  }
};

const matchesDom = (
  source: Extract<EventSource, { _tag: "Dom" }>,
  subscriptionId: EventSubscriptionId,
  event: HubEvent,
): boolean =>
  event.kind === "dom" &&
  event.tabId === source.tabId &&
  (event.subscriptionId === subscriptionId ||
    (event.detail !== null &&
      typeof event.detail === "object" &&
      (event.detail as Record<string, unknown>)["selector"] === source.selector));

const matchesNetwork = (
  source: Extract<EventSource, { _tag: "Network" }>,
  subscriptionId: EventSubscriptionId,
  event: HubEvent,
): boolean =>
  event.kind === "network" &&
  event.tabId === source.tabId &&
  event.detail !== null &&
  typeof event.detail === "object" &&
  (() => {
    const detail = event.detail as { url?: string; body?: unknown };
    if (detail.url === undefined || matchTemplate(source.pathTemplate, detail.url) === null)
      return false;
    if (source.field === null) return true;
    if (source.equals !== undefined && source.equals !== null)
      return event.matched?.includes(subscriptionId) ?? false;
    return fieldAt(detail.body, source.field) !== undefined;
  })();

const TAB_KIND: Record<string, HubEvent["kind"]> = {
  FormError: "formError",
  Download: "download",
  Dialog: "dialog",
  Navigation: "navigation",
};

const matches = (
  source: EventSource,
  subscriptionId: EventSubscriptionId,
  event: HubEvent,
): boolean => {
  if (event.kind === "overflow")
    return source._tag === "Network" && event.tabId !== null && event.tabId === source.tabId;
  switch (source._tag) {
    case "Dom":
      return matchesDom(source, subscriptionId, event);
    case "Network":
      return matchesNetwork(source, subscriptionId, event);
    case "FormError":
    case "Dialog":
    case "Navigation":
      return event.kind === TAB_KIND[source._tag] && event.tabId === source.tabId;
    case "Download":
      return event.kind === "download" && (source.tabId === null || event.tabId === source.tabId);
    case "AppEvent":
      return (
        event.kind === "appEvent" &&
        event.detail !== null &&
        typeof event.detail === "object" &&
        (event.detail as Record<string, unknown>)["appId"] === source.appId &&
        (event.detail as Record<string, unknown>)["event"] === source.event
      );
    case "Mail":
      return event.kind === "mail";
  }
};

const holderKeyOf = (principal: AgentActivitySnapshot["leases"][number]["principal"]): string =>
  principal._tag === "Thread" ? `thread:${principal.threadId}` : `client:${principal.clientId}`;

const make = Effect.gen(function* () {
  const store = yield* openPerceptionStore(yield* areaDatabasePath("perception"));
  const siteTools = yield* SiteTools;
  const active = new Map<EventSubscriptionId, ActiveSub>();
  const waiters = new Map<EventSubscriptionId, Waiter[]>();
  const recent = new Map<EventSubscriptionId, HubEvent[]>();
  const losses = new Map<EventSubscriptionId, { subscription: number; capture: number }>();
  const noticeWasLast = new Set<EventSubscriptionId>();
  const feed = yield* PubSub.unbounded<HubEvent>();
  const ended = new Map<EventSubscriptionId, AgentKey>();
  let holdings: ReadonlyMap<string, ReadonlySet<string>> = new Map();

  for (const { subscription, holderThreadId } of yield* store.listSubscriptions()) {
    active.set(subscription.id, { subscription, holderThreadId, stopped: false });
  }

  yield* Stream.fromPubSub(siteTools.samples).pipe(
    Stream.runForEach((batch) => ingest(batch)),
    Effect.forkScoped,
  );

  const holds = (owner: AgentKey, holderThreadId: string, tabId: string): boolean => {
    const holders = holdings.get(tabId);
    return holders !== undefined && (holders.has(owner) || holders.has(`thread:${holderThreadId}`));
  };

  const authorized = (entry: ActiveSub, eventTabId: string | null): boolean => {
    if (entry.stopped) return false;
    const sourceTab = tabOf(entry.subscription.source);
    if (sourceTab === undefined) return true;
    const tab = sourceTab ?? eventTabId;
    return tab !== null && holds(entry.subscription.owner, entry.holderThreadId, tab);
  };

  const toResult = (event: HubEvent): WaitEventResult => ({
    _tag: "Fired",
    at: event.at as never,
    detail: event.detail,
  });

  const overflowDetail = (dropped: number, where: "subscription" | "capture"): JsonValue => ({
    overflow: { dropped, where },
  });

  const noticeDetail = (loss: { subscription: number; capture: number }): JsonValue => ({
    overflow: {
      dropped: loss.subscription + loss.capture,
      where:
        loss.subscription > 0 && loss.capture > 0
          ? "both"
          : loss.subscription > 0
            ? "subscription"
            : "capture",
    },
  });

  const droppedIn = (event: HubEvent): number => {
    const overflow = (event.detail as { overflow?: { dropped?: unknown } } | null)?.overflow;
    return typeof overflow?.dropped === "number" && overflow.dropped > 0 ? overflow.dropped : 0;
  };

  const addLoss = (id: EventSubscriptionId, where: "subscription" | "capture", dropped: number) => {
    if (dropped <= 0) return;
    const loss = losses.get(id) ?? { subscription: 0, capture: 0 };
    loss[where] += dropped;
    losses.set(id, loss);
  };

  const removeWaiter = (id: EventSubscriptionId, waiter: Waiter) => {
    const list = waiters.get(id);
    if (list === undefined) return;
    const index = list.indexOf(waiter);
    if (index >= 0) list.splice(index, 1);
    if (list.length === 0) waiters.delete(id);
  };

  const deliverUnsafe = (id: EventSubscriptionId, event: HubEvent) => {
    const list = waiters.get(id);
    const waiter = list?.shift();
    if (list !== undefined && list.length === 0) waiters.delete(id);
    if (waiter !== undefined) {
      waiter.delivered = event;
      if (event.kind === "overflow") noticeWasLast.add(id);
      else noticeWasLast.delete(id);
      Deferred.doneUnsafe(waiter.deferred, Effect.succeed(toResult(event)));
      return;
    }
    if (event.kind === "overflow") {
      addLoss(id, "capture", droppedIn(event));
      return;
    }
    const queue = recent.get(id) ?? [];
    queue.push(event);
    if (queue.length > RECENT_PER_SUBSCRIPTION) {
      queue.shift();
      addLoss(id, "subscription", 1);
    }
    recent.set(id, queue);
  };

  const nextDeliveryUnsafe = (id: EventSubscriptionId, nowMs: number): WaitEventResult | null => {
    const buffered = recent.get(id);
    const hasBuffered = buffered !== undefined && buffered.length > 0;
    const loss = losses.get(id);
    if (loss !== undefined && (!hasBuffered || !noticeWasLast.has(id))) {
      losses.delete(id);
      noticeWasLast.add(id);
      return { _tag: "Fired", at: iso(nowMs) as never, detail: noticeDetail(loss) };
    }
    if (!hasBuffered) return null;
    const next = buffered.shift()!;
    if (buffered.length === 0) recent.delete(id);
    noticeWasLast.delete(id);
    return toResult(next);
  };

  const endUnsafe = (id: EventSubscriptionId) => {
    const entry = active.get(id);
    if (entry !== undefined) {
      entry.stopped = true;
      ended.set(id, entry.subscription.owner);
      if (ended.size > ENDED_REMEMBERED) ended.delete(ended.keys().next().value!);
    }
    recent.delete(id);
    losses.delete(id);
    noticeWasLast.delete(id);
    const list = waiters.get(id) ?? [];
    waiters.delete(id);
    for (const waiter of list)
      Deferred.doneUnsafe(waiter.deferred, Effect.succeed({ _tag: "Stopped" }));
    return list.length;
  };

  const fire: EventHub["Service"]["fire"] = Effect.fn("EventHub.fire")(function* (event) {
    const stamped: HubEvent = {
      ...event,
      at: event.at ?? iso(yield* Clock.currentTimeMillis),
    };
    const fired = yield* Effect.sync(() => {
      let count = 0;
      for (const [id, entry] of active) {
        if (!authorized(entry, stamped.tabId)) continue;
        if (!matches(entry.subscription.source, entry.subscription.id, stamped)) continue;
        count += 1;
        deliverUnsafe(id, stamped);
      }
      return count;
    });
    yield* PubSub.publish(feed, stamped);
    return fired;
  });

  const ingest: EventHub["Service"]["ingestSamples"] = (batch) =>
    Effect.forEach([...overflowOf(batch), ...batch.samples.map(sampleEvent(batch))], fire).pipe(
      Effect.map((counts) => counts.reduce((a, b) => a + b, 0)),
    );

  const overflowOf = (batch: CapturedBatch): ReadonlyArray<Omit<HubEvent, "at">> =>
    batch.dropped === undefined || batch.dropped <= 0
      ? []
      : [
          {
            subscriptionId: null,
            kind: "overflow",
            tabId: batch.tabId,
            detail: overflowDetail(batch.dropped, "capture"),
          },
        ];

  const sampleEvent =
    (batch: CapturedBatch) =>
    (sample: CapturedBatch["samples"][number]): Omit<HubEvent, "at"> => ({
      subscriptionId: null,
      kind: "network",
      tabId: batch.tabId,
      matched: sample.matched,
      detail: {
        url: sample.url,
        method: sample.method,
        status: sample.responseStatus,
        body: sample.responseBody,
      } as JsonValue,
    });

  const liveEntries = () => [...active.values()].filter((entry) => !entry.stopped);

  const hasWatchFor: EventHub["Service"]["hasWatchFor"] = (tabId) => {
    if (tabId === undefined) return false;
    for (const entry of liveEntries()) {
      const sourceTab = tabOf(entry.subscription.source);
      if (sourceTab === undefined) continue;
      if ((sourceTab === tabId || sourceTab === null) && authorized(entry, tabId)) return true;
    }
    return false;
  };

  const domSubscriptions = Effect.sync(() =>
    liveEntries()
      .filter(
        (entry) =>
          entry.subscription.source._tag === "Dom" ||
          entry.subscription.source._tag === "FormError" ||
          entry.subscription.source._tag === "Dialog" ||
          entry.subscription.source._tag === "Navigation" ||
          entry.subscription.source._tag === "Download",
      )
      .map((entry) => entry.subscription),
  );

  const networkSubscriptions = Effect.sync(() =>
    liveEntries()
      .filter((entry) => entry.subscription.source._tag === "Network")
      .map((entry) => entry.subscription),
  );

  yield* siteTools.registerCaptureCheck((_origin, tabId) => {
    if (tabId === undefined) return false;
    return liveEntries().some(
      (entry) =>
        entry.subscription.source._tag === "Network" &&
        entry.subscription.source.tabId === tabId &&
        authorized(entry, tabId),
    );
  });

  yield* siteTools.registerWatchSource((tabId) =>
    liveEntries().flatMap((entry) => {
      const source = entry.subscription.source;
      if (source._tag !== "Network" || source.tabId !== tabId || source.field === null) return [];
      if (source.equals === null || !authorized(entry, tabId)) return [];
      return [
        {
          id: entry.subscription.id,
          pathTemplate: source.pathTemplate,
          field: source.field,
          equals: source.equals,
        },
      ];
    }),
  );

  const subscribe: EventHub["Service"]["subscribe"] = Effect.fn("EventHub.subscribe")(
    function* (holder, source, deliver) {
      const sourceTab = tabOf(source);
      if (
        sourceTab !== undefined &&
        sourceTab !== null &&
        !holds(holder.owner, holder.threadId, sourceTab)
      )
        return null;
      const subscription: EventSubscription = {
        id: EventSubscriptionId.make(`sub_${randomId()}`),
        owner: holder.owner,
        source,
        deliver,
        createdAt: iso(yield* Clock.currentTimeMillis) as EventSubscription["createdAt"],
      };
      yield* store.saveSubscription(subscription, holder.threadId);
      active.set(subscription.id, {
        subscription,
        holderThreadId: holder.threadId,
        stopped: false,
      });
      yield* siteTools.notifyCaptureChanged;
      return subscription;
    },
  );

  const unsubscribe: EventHub["Service"]["unsubscribe"] = Effect.fn("EventHub.unsubscribe")(
    function* (owner, id) {
      const owned = yield* Effect.sync(() => {
        const entry = active.get(id);
        if (entry === undefined || entry.subscription.owner !== owner) return false;
        endUnsafe(id);
        active.delete(id);
        return true;
      });
      if (!owned) return false;
      yield* store.dropSubscription(id);
      yield* siteTools.notifyCaptureChanged;
      return true;
    },
  );

  const endWhere = (predicate: (entry: ActiveSub) => boolean) =>
    Effect.sync(() => {
      const ended: EventSubscriptionId[] = [];
      for (const [id, entry] of active) {
        if (entry.stopped || !predicate(entry)) continue;
        endUnsafe(id);
        active.delete(id);
        ended.push(id);
      }
      return ended;
    }).pipe(
      Effect.tap((ended) =>
        Effect.forEach(ended, (id) => store.dropSubscription(id).pipe(Effect.ignore), {
          discard: true,
        }),
      ),
      Effect.tap((ended) => (ended.length > 0 ? siteTools.notifyCaptureChanged : Effect.void)),
      Effect.map((ended) => ended.length),
    );

  const stopOwner: EventHub["Service"]["stopOwner"] = (owner) =>
    endWhere((entry) => entry.subscription.owner === owner);

  const syncHoldings: EventHub["Service"]["syncHoldings"] = (activity) =>
    Effect.suspend(() => {
      const next = new Map<string, Set<string>>();
      const add = (tabId: string, key: string) => {
        const set = next.get(tabId) ?? new Set<string>();
        set.add(key);
        next.set(tabId, set);
      };
      for (const lease of activity.leases) add(lease.tabId, holderKeyOf(lease.principal));
      for (const tab of activity.backgroundTabs) add(tab.tabId, `thread:${tab.threadId}`);
      holdings = next;
      return endWhere((entry) => {
        const sourceTab = tabOf(entry.subscription.source);
        return (
          sourceTab !== undefined &&
          sourceTab !== null &&
          !holds(entry.subscription.owner, entry.holderThreadId, sourceTab)
        );
      });
    });

  const waitFor: EventHub["Service"]["waitFor"] = Effect.fn("EventHub.waitFor")(
    function* (owner, subscriptionId, timeoutMs) {
      const nowMs = yield* Clock.currentTimeMillis;
      const parked = yield* Effect.sync(
        ():
          | { readonly _tag: "Unknown" }
          | { readonly _tag: "Now"; readonly result: WaitEventResult }
          | { readonly _tag: "Parked"; readonly waiter: Waiter } => {
          const entry = active.get(subscriptionId);
          if (entry === undefined)
            return ended.get(subscriptionId) === owner
              ? { _tag: "Now", result: { _tag: "Stopped" } }
              : { _tag: "Unknown" };
          if (entry.subscription.owner !== owner) return { _tag: "Unknown" };
          if (entry.stopped) return { _tag: "Now", result: { _tag: "Stopped" } };
          const next = nextDeliveryUnsafe(subscriptionId, nowMs);
          if (next !== null) return { _tag: "Now", result: next };
          const waiter: Waiter = {
            deferred: Deferred.makeUnsafe<WaitEventResult>(),
            delivered: null,
          };
          const list = waiters.get(subscriptionId) ?? [];
          list.push(waiter);
          waiters.set(subscriptionId, list);
          return { _tag: "Parked", waiter };
        },
      );
      if (parked._tag === "Unknown") return null;
      if (parked._tag === "Now") return parked.result;
      const { waiter } = parked;
      return yield* Deferred.await(waiter.deferred).pipe(
        Effect.timeoutOrElse({
          duration: timeoutMs,
          orElse: () =>
            Effect.sync((): WaitEventResult => {
              removeWaiter(subscriptionId, waiter);
              return waiter.delivered === null ? { _tag: "TimedOut" } : toResult(waiter.delivered);
            }),
        }),
        Effect.onExit((exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : Effect.sync(() => {
                removeWaiter(subscriptionId, waiter);
                if (waiter.delivered === null || active.get(subscriptionId)?.stopped !== false)
                  return;
                const queue = recent.get(subscriptionId) ?? [];
                queue.unshift(waiter.delivered);
                recent.set(subscriptionId, queue);
              }),
        ),
      );
    },
  );

  const subscriptions = Effect.sync(() => liveEntries().map((entry) => entry.subscription));

  return EventHub.of({
    subscribe,
    unsubscribe,
    waitFor,
    fire,
    ingestSamples: ingest,
    hasWatchFor,
    domSubscriptions,
    networkSubscriptions,
    stopOwner,
    syncHoldings,
    subscriptions,
    store,
  });
});

export const layer = Layer.effect(EventHub, make);
