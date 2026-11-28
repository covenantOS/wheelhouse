import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AgentControl } from "../browser/agents/AgentControl.ts";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import * as FabricService from "./FabricService.ts";
import { layerTools as handlersLayer } from "./handlers.ts";
import { layer as routes } from "./routes.ts";
import { FabricToolkit } from "./tools.ts";
import { layerVisibility } from "./visibility.ts";

/**
 * preludes, one endpoint, spawn, sheet runs, personas and
 * compete (2.2, 2.7, 2.9, 2.10). The service holds the personas, the frozen preludes, the
 * outside-client exposure registry and the running fan-outs; orchestration runs in the tool
 * handlers on `ActionPipeline.run`. Stop all, from any surface, cancels every running fan-out.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const fabric = yield* FabricService.FabricService;
    const control = yield* AgentControl;
    yield* control.onStopAll(fabric.cancelAll.pipe(Effect.as(true)));
  }),
).pipe(Layer.provideMerge(FabricService.layer));

/** `GET /api/slp-browser/fabric/personas` and `/jobs`, read only. */
export const layerRoutes = routes;

/** `persona_list`, `agent_spawn`, `agent_merge`, `sheet_run`, `compete`, and the `/mcp` visibility filter. */
export const layerTools = (registrars: ForkToolkitRegistrars) =>
  Layer.mergeAll(registrars.toolkit(FabricToolkit, handlersLayer), layerVisibility);
