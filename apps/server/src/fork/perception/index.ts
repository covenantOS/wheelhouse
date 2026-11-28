import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { registerServerCdpTap } from "../cdpTaps.ts";
import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import { layer as hubLayer, EventHub } from "./EventHub.ts";
import { layerTools as handlersLayer } from "./handlers.ts";
import { layer as service } from "./Perception.ts";
import { layerRoutes as routes } from "./routes.ts";
import { makeDomTap } from "./serverDomTap.ts";
import { PerceptionToolkit } from "./tools.ts";

/**
 * perception half: `page_map` folds AX + DOM extract +
 * learned site tools into a ≤1.5k-token map cached per URL pattern; `space_read` reasons over a
 * space's tabs; DOM/network subscriptions park `wait_event` on a Deferred until they fire.
 */
const tapRegistration = Layer.effectDiscard(
  Effect.acquireRelease(
    Effect.gen(function* () {
      const hub = yield* EventHub;
      return registerServerCdpTap(
        makeDomTap({
          domSubscriptions: () => hub.domSubscriptions,
          hasWatchFor: hub.hasWatchFor,
          fire: hub.fire,
        }),
      );
    }),
    (unregister) => Effect.sync(() => unregister()),
  ),
);

/** One EventHub instance feeds the service, the tap and the routes — provideMerge, not mergeAll. */
export const layer = Layer.mergeAll(service, tapRegistration).pipe(Layer.provideMerge(hubLayer));

/** `POST /api/slp-browser/perception/*` — the desktop tap's event/subscription wire. */
export const layerRoutes = routes;

/** `page_map`, `space_read`, `subscribe`, `wait_event`. */
export const layerTools = (registrars: ForkToolkitRegistrars) =>
  registrars.toolkit(PerceptionToolkit, handlersLayer);
