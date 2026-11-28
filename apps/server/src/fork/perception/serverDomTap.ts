/**
 * Installs the DOM observer inside server-browser tabs through the CDP tap seam: binding +
 * addScriptToEvaluateOnNewDocument (covers every future navigation) plus an immediate evaluate
 * for the page already loaded. Observer emits arrive as `Runtime.bindingCalled` → `hub.fire`.
 */
import * as Effect from "effect/Effect";

import type { EventSubscription } from "@t3tools/contracts";

import type { ServerCdpTap, ServerCdpTabRef } from "../cdpTaps.ts";
import { domObserverInstall, PERCEPTION_BINDING } from "./pageScript.ts";
import type { HubEvent } from "./EventHub.ts";

const domSpec = (subscription: EventSubscription) => {
  const source = subscription.source;
  if (source._tag !== "Dom") return null;
  return { id: subscription.id, selector: source.selector, condition: source.condition };
};

export const makeDomTap = (input: {
  readonly domSubscriptions: () => Effect.Effect<ReadonlyArray<EventSubscription>>;
  readonly hasWatchFor: (tabId: string | undefined) => boolean;
  readonly fire: (event: Omit<HubEvent, "at">) => Effect.Effect<number>;
}): ServerCdpTap => {
  const installed = new Map<string, boolean>();
  const keyOf = (tab: ServerCdpTabRef) => `${tab.threadId}\u0000${tab.tabId}`;

  return {
    name: "perception.domTap",
    attached(tab, session) {
      session.on("Runtime.bindingCalled", (params) => {
        const p = params as { name?: string; payload?: string };
        if (p.name !== PERCEPTION_BINDING || p.payload === undefined) return;
        try {
          const emitted = JSON.parse(p.payload) as {
            id?: string | null;
            kind?: string;
            detail?: unknown;
          };
          const kind =
            emitted.kind === "formError" ? "formError" : emitted.kind === "dom" ? "dom" : null;
          if (kind === null) return;
          Effect.runFork(
            input.fire({
              subscriptionId: (emitted.id ?? null) as HubEvent["subscriptionId"],
              kind,
              tabId: tab.tabId,
              detail: (emitted.detail ?? null) as HubEvent["detail"],
            }),
          );
        } catch {
          return;
        }
      });
      session.on("Page.javascriptDialogOpening", (params) => {
        const p = params as { type?: string; message?: string };
        Effect.runFork(
          input.fire({
            subscriptionId: null,
            kind: "dialog",
            tabId: tab.tabId,
            detail: { type: p.type ?? "alert", message: p.message ?? "" } as never,
          }),
        );
      });
      session.on("Page.frameNavigated", (params) => {
        const p = params as { frame?: { url?: string; parentId?: string } };
        if (p.frame?.parentId !== undefined) return; // top frame only
        installed.delete(keyOf(tab));
        Effect.runFork(
          input.fire({
            subscriptionId: null,
            kind: "navigation",
            tabId: tab.tabId,
            detail: { url: p.frame?.url ?? "" } as never,
          }),
        );
        install(tab, session);
      });
      install(tab, session);
    },
    detached(tab) {
      installed.delete(keyOf(tab));
    },
  };

  function install(tab: ServerCdpTabRef, session: Parameters<ServerCdpTap["attached"]>[1]) {
    if (!input.hasWatchFor(tab.tabId)) return;
    void Effect.runPromise(
      Effect.gen(function* () {
        const subs = yield* input.domSubscriptions();
        const specs = subs
          .filter((sub) => sub.source._tag === "Dom" && sub.source.tabId === tab.tabId)
          .map(domSpec)
          .filter((spec): spec is NonNullable<typeof spec> => spec !== null);
        yield* Effect.promise(() =>
          session.send("Runtime.addBinding", { name: PERCEPTION_BINDING }),
        ).pipe(Effect.ignore);
        yield* Effect.promise(() => session.send("Runtime.enable", {})).pipe(Effect.ignore);
        yield* Effect.promise(() => session.send("Page.enable", {})).pipe(Effect.ignore);
        const expression = domObserverInstall(specs);
        yield* Effect.promise(() =>
          session.send("Page.addScriptToEvaluateOnNewDocument", { source: expression }),
        ).pipe(Effect.ignore);
        yield* Effect.promise(() =>
          session.send("Runtime.evaluate", { expression, returnByValue: true }),
        ).pipe(Effect.ignore);
        installed.set(keyOf(tab), true);
      }),
    ).catch(() => undefined);
  }
};
