/**
 * the NativeHost wire service, its
 * desktop-only routes, the native_* toolkit on ActionPipeline and the cross-app plan executor.
 * Mission-control Stop reaches the host through `control.onStopAll`.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AgentControl } from "../browser/agents/AgentControl.ts";
import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import { layerTools as handlersLayer } from "./handlers.ts";
import { layer as hostLayer, NativeHost } from "./NativeHost.ts";
import { layer as plansLayer } from "./plan.ts";
import { layerPlanPorts as planPorts } from "./planPorts.ts";
import { layerRoutes } from "./routes.ts";
import { NativeToolkit } from "./tools.ts";

const stopHook = Layer.effectDiscard(
  Effect.gen(function* () {
    const control = yield* AgentControl;
    const host = yield* NativeHost;
    yield* control.onStopAll(host.stopAll().pipe(Effect.as(true)));
  }),
);

export const layer = stopHook.pipe(Layer.provideMerge(plansLayer), Layer.provideMerge(hostLayer));

export { layerRoutes };

/** File-read and Keystone Stage 1B plan ports for cross-app plans. */
export const layerPlanPorts = planPorts;

export const layerTools = (registrars: ForkToolkitRegistrars) =>
  registrars.toolkit(NativeToolkit, handlersLayer);

/** @public */
export { CrossAppPlans, PlanPortsService, type PlanPorts } from "./plan.ts";
/** @public */
export { NativeHost } from "./NativeHost.ts";
