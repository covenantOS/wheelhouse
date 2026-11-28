/**
 * The server-browser Network tap (ARCHITECTURE-W2 2.4.2): one shared `makeTabTap` per CDP session,
 * enabled while the tab's origin is taught or network-subscribed and disabled when that ends.
 * `recheck` re-evaluates every tab after teaching or subscriptions change. Taps must not throw.
 */
import * as Effect from "effect/Effect";

import type { CapturedSample } from "./samples.ts";
import { makeTabTap, type NetworkWatch, type StructureLedger, type TabTap } from "./tapCore.ts";
import {
  claimServerCdpDomain,
  type ServerCdpSession,
  type ServerCdpTap,
  type ServerCdpTabRef,
} from "../cdpTaps.ts";

const NETWORK_EVENTS = [
  "Network.requestWillBeSent",
  "Network.responseReceived",
  "Network.loadingFinished",
  "Network.loadingFailed",
] as const;

interface TabState {
  readonly tab: ServerCdpTabRef;
  readonly session: ServerCdpSession;
  readonly tap: TabTap;
  readonly listeners: Array<readonly [string, (params: unknown) => void]>;
  checks: number;
  origin: string | null;
}

export const makeNetTap = (input: {
  readonly enabled: (origin: string, tabId: string | undefined) => Effect.Effect<boolean>;
  readonly onBatch: (
    tab: ServerCdpTabRef,
    origin: string,
    samples: ReadonlyArray<CapturedSample>,
    dropped: number,
  ) => void;
  readonly probeSource: string;
  readonly watches: (tabId: string) => ReadonlyArray<NetworkWatch>;
  readonly maxPending?: number;
  readonly ledger?: StructureLedger;
}): ServerCdpTap & { readonly recheck: () => void } => {
  const states = new Map<string, TabState>();
  const keyOf = (tab: ServerCdpTabRef) => `${tab.threadId}\u0000${tab.tabId}`;

  const evaluate = (state: TabState) => {
    state.checks += 1;
    const check = state.checks;
    void Effect.runPromise(
      Effect.gen(function* () {
        const location = (yield* Effect.promise(() =>
          state.session.send("Runtime.evaluate", {
            expression: "location.origin",
            returnByValue: true,
          }),
        )) as { result?: { value?: unknown } } | undefined;
        const origin = typeof location?.result?.value === "string" ? location.result.value : null;
        const on = origin !== null && (yield* input.enabled(origin, state.tab.tabId));
        if (check !== state.checks || states.get(keyOf(state.tab)) !== state) return;
        state.origin = origin;
        state.tap.setEnabled(on);
      }),
    ).catch(() => undefined);
  };

  return {
    name: "siteTools.netTap",
    attached(tab, session) {
      const state: TabState = {
        tab,
        session,
        listeners: [],
        checks: 0,
        origin: null,
        tap: makeTabTap({
          send: session.send,
          probeSource: () => input.probeSource,
          watches: () => input.watches(tab.tabId),
          emit: (sample) =>
            input.onBatch(tab, new URL(sample.url).origin, [sample as CapturedSample], 0),
          claimNetwork: () => claimServerCdpDomain(session, "Network", "siteTools.netTap"),
          overflow: (dropped) => {
            if (state.origin !== null) input.onBatch(tab, state.origin, [], dropped);
          },
          maxPending: input.maxPending,
          ledger: input.ledger,
        }),
      };
      states.set(keyOf(tab), state);
      for (const event of NETWORK_EVENTS) {
        const listener = (params: unknown) =>
          state.tap.message(event, (params ?? {}) as Record<string, unknown>);
        session.on(event, listener);
        state.listeners.push([event, listener]);
      }
      const navigated = (params: unknown) => {
        if ((params as { frame?: { parentId?: string } }).frame?.parentId === undefined)
          evaluate(state);
      };
      session.on("Page.frameNavigated", navigated);
      state.listeners.push(["Page.frameNavigated", navigated]);
      evaluate(state);
    },
    detached(tab) {
      const state = states.get(keyOf(tab));
      if (state === undefined) return;
      states.delete(keyOf(tab));
      for (const [event, listener] of state.listeners) state.session.off(event, listener);
      state.tap.setEnabled(false);
      state.tap.detach();
    },
    recheck() {
      for (const state of states.values()) evaluate(state);
    },
  };
};
