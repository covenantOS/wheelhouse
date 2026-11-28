import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AgentControl } from "../browser/agents/AgentControl.ts";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import * as CoBrowseModule from "./CoBrowse.ts";
import { layerTools as handlersLayer } from "./handlers.ts";
import * as HumanModule from "./HumanService.ts";
import { layer as routes } from "./routes.ts";
import { HumanToolkit } from "./tools.ts";

/** Stop all, from any surface, also ends every open ask on the phone and the desktop. */
const layerStopAsks = Layer.effectDiscard(
  Effect.gen(function* () {
    const human = yield* HumanModule.HumanService;
    const control = yield* AgentControl;
    yield* control.onStopAll(
      human.stopAllAsks.pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("Stop all could not end every open ask", { cause }).pipe(
            Effect.as(false),
          ),
        ),
      ),
    );
  }),
);

export const layer = Layer.mergeAll(CoBrowseModule.layer, layerStopAsks).pipe(
  Layer.provideMerge(HumanModule.layer),
);

export type {
  CoBrowseAccess,
  CoBrowseFlag,
  CoBrowseGrantWithSecret,
  CoBrowseOwner,
  CoBrowseRefusal,
  CoBrowseSession,
  CoBrowseTarget,
  GrantInput,
} from "./CoBrowse.ts";
export type { GuestActionOutcome } from "./guestActions.ts";
export type { HumanEvent, HumanReceipt, PendingAsk } from "./HumanService.ts";
export type { HumanDeviceKind, PresenceEntry, RoutingDecision } from "./routing.ts";

export const layerRoutes = routes;
export const layerTools = (registrars: ForkToolkitRegistrars) =>
  registrars.toolkit(HumanToolkit, handlersLayer);
