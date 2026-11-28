import type { AgentActivitySnapshot, SlpBrowserBridge } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import {
  applyRequestEvent,
  type AgentRequestEvent,
  type AgentRequestsState,
  EMPTY_ACTIVITY,
  EMPTY_REQUESTS,
} from "./agentActivity.logic";

interface AgentStore {
  activity: AgentActivitySnapshot;
  requests: AgentRequestsState;
  readonly listeners: Set<() => void>;
  dispose: (() => void) | null;
}

const stores = new WeakMap<SlpBrowserBridge, AgentStore>();

const notify = (store: AgentStore) => {
  for (const listener of store.listeners) listener();
};

const start = (bridge: SlpBrowserBridge, store: AgentStore) => {
  const apply = (event: AgentRequestEvent) => {
    store.requests = applyRequestEvent(store.requests, event);
    notify(store);
  };
  const unsubscribers = [
    bridge.onAgentActivityChanged((activity) => {
      store.activity = activity;
      notify(store);
    }),
    bridge.onLendRequest((request) => apply({ type: "lendRequest", request })),
    bridge.onLendRequestSettled(({ requestId }) =>
      apply({ type: "lendRequestSettled", requestId }),
    ),
    bridge.onHandoff((handoff) => apply({ type: "handoff", handoff })),
    bridge.onHandoffSettled(({ handoffId }) => apply({ type: "handoffSettled", handoffId })),
  ];
  void bridge
    .getAgentActivity()
    .then((activity) => {
      store.activity = activity;
      notify(store);
    })
    .catch(() => undefined);
  void bridge
    .listPendingAgentRequests()
    .then((pending) => {
      for (const request of pending.lendRequests) apply({ type: "lendRequest", request });
      for (const handoff of pending.handoffs) apply({ type: "handoff", handoff });
    })
    .catch(() => undefined);
  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
};

const storeFor = (bridge: SlpBrowserBridge): AgentStore => {
  let store = stores.get(bridge);
  if (store === undefined) {
    store = {
      activity: EMPTY_ACTIVITY,
      requests: EMPTY_REQUESTS,
      listeners: new Set(),
      dispose: null,
    };
    stores.set(bridge, store);
  }
  return store;
};

const subscribers = new WeakMap<SlpBrowserBridge, (listener: () => void) => () => void>();
const subscribeNothing = () => () => undefined;

const subscribe = (bridge: SlpBrowserBridge | undefined) => {
  if (bridge === undefined) return subscribeNothing;
  let subscriber = subscribers.get(bridge);
  if (subscriber === undefined) {
    subscriber = subscribeTo(bridge);
    subscribers.set(bridge, subscriber);
  }
  return subscriber;
};

const subscribeTo = (bridge: SlpBrowserBridge) => (listener: () => void) => {
  const store = storeFor(bridge);
  store.listeners.add(listener);
  store.dispose ??= start(bridge, store);
  return () => {
    store.listeners.delete(listener);
    if (store.listeners.size === 0) {
      store.dispose?.();
      store.dispose = null;
    }
  };
};

export const defaultAgentBridge = (): SlpBrowserBridge | undefined =>
  typeof window === "undefined" ? undefined : window.desktopBridge?.slpBrowser;

/** Every lent tab and agent tab, live from the desktop. */
export function useAgentActivity(bridge: SlpBrowserBridge | undefined): AgentActivitySnapshot {
  return useSyncExternalStore(
    subscribe(bridge),
    () => (bridge === undefined ? EMPTY_ACTIVITY : storeFor(bridge).activity),
    () => EMPTY_ACTIVITY,
  );
}

/** Lend requests and handoffs waiting for the user. */
export function useAgentRequests(bridge: SlpBrowserBridge | undefined): AgentRequestsState {
  return useSyncExternalStore(
    subscribe(bridge),
    () => (bridge === undefined ? EMPTY_REQUESTS : storeFor(bridge).requests),
    () => EMPTY_REQUESTS,
  );
}
