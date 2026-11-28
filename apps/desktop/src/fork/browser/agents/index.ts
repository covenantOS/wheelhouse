import * as Layer from "effect/Layer";

import * as AgentLeaseRegistry from "./AgentLeaseRegistry.ts";
import * as AgentTray from "./AgentTray.ts";

/**
 * `SlpBrowserAgentHooks` backed by the browser environment's server: replaces
 * `defaultAgentHooksLayer` in the fork layer. Needs the store, tab engine and browser windows.
 */
export const layer = AgentLeaseRegistry.layerHooks.pipe(
  Layer.provide(Layer.merge(AgentLeaseRegistry.layerAgentLink, AgentTray.layer)),
);
