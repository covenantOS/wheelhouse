import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { registerServerCdpTap } from "../cdpTaps.ts";
import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import { layerTools as handlersLayer } from "./handlers.ts";
import { layerRoutes as routes } from "./routes.ts";
import { makeNetTap } from "./serverTap.ts";
import { layer as service, SiteTools } from "./SiteTools.ts";
import { SiteToolsToolkit } from "./tools.ts";

/**
 * site half: taught origins' XHR/fetch calls are
 * captured through the CDP tap registries, inferred into typed `SiteEndpoint` rows under
 * `<stateDir>/slp-browser/siteTools.sqlite`, and replayed as in-page fetches via `site_call`.
 * Header values never leave the page; only names and their sources are stored.
 */
const tapRegistration = Layer.effectDiscard(
  Effect.acquireRelease(
    Effect.gen(function* () {
      const tools = yield* SiteTools;
      const context = yield* Effect.context();
      const enabled = Effect.fn("siteTools.tapEnabled")(function* (
        origin: string,
        tabId: string | undefined,
      ) {
        if (yield* tools.isTaught(origin).pipe(Effect.orElseSucceed(() => false))) return true;
        return yield* tools.extraCaptureCheck(origin, tabId);
      });
      const tap = makeNetTap({
        enabled,
        ledger: tools.ledger,
        probeSource: tools.probeSource,
        watches: tools.networkWatches,
        onBatch: (tab, origin, batch, dropped) => {
          Effect.runForkWith(context)(
            tools
              .ingestBatch({
                origin,
                tabId: tab.tabId,
                samples: batch,
                ...(dropped > 0 ? { dropped } : {}),
              })
              .pipe(Effect.catch((error) => Effect.logWarning("siteTools ingest failed", error))),
          );
        },
      });
      const changes = Effect.runForkWith(context)(
        Stream.fromPubSub(tools.captureChanged).pipe(
          Stream.runForEach(() => Effect.sync(() => tap.recheck())),
        ),
      );
      const unregister = registerServerCdpTap(tap);
      return () => {
        unregister();
        Effect.runForkWith(context)(Fiber.interrupt(changes));
      };
    }),
    (unregister) => Effect.sync(() => unregister()),
  ),
);

/** The tap must share the one SiteTools instance (same store + sample PubSub) — provideMerge. */
export const layer = Layer.provideMerge(tapRegistration, service);

/** `POST /api/slp-browser/site-tools/samples` from the desktop tap; teach/list/export/override. */
export const layerRoutes = routes;

/** `site_tools`, `site_call`, `site_teach` — the stable meta-tools. */
export const layerTools = (registrars: ForkToolkitRegistrars) =>
  registrars.toolkit(SiteToolsToolkit, handlersLayer);
