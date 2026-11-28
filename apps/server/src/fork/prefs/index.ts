import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import { layerTools as handlersLayer } from "./handlers.ts";
import { layerRoutes as routes } from "./routes.ts";
import { layer as prefs } from "./SitePrefs.ts";
import { PrefsToolkit } from "./tools.ts";

/**
 * per-site preferences in
 * `<stateDir>/slp-browser/prefs.sqlite`. Agents read them with `prefs_read` and the form
 * autopilot applies them; only Will's own choices write them (the routes below, or the human
 * lane's "always for this site" through `SitePrefs.learn`).
 */
export const layer = prefs;

export const layerRoutes = routes;

/** `prefs_read`. */
export const layerTools = (registrars: ForkToolkitRegistrars) =>
  registrars.toolkit(PrefsToolkit, handlersLayer);
