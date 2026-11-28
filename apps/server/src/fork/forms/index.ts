import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import { layer as autopilot } from "./FormAutopilot.ts";
import { layerTools as handlersLayer } from "./handlers.ts";
import { FormsToolkit } from "./tools.ts";

/**
 * form autopilot with provenance. The desktop scans
 * the form, types the planned values and draws a chip per field; the server picks each value's
 * source (preferences, Keystone, Flow, vault) and returns a value-free summary.
 */
export const layer = autopilot;

/** No HTTP routes: the desktop reaches the service through the secret job queue. */
export { layerRoutes } from "./routes.ts";

/** `form_fill`. */
export const layerTools = (registrars: ForkToolkitRegistrars) =>
  registrars.toolkit(FormsToolkit, handlersLayer);
