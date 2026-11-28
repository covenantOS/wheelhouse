import { layer as adopt } from "./AdoptT3.ts";
import { layerRoutes as routes } from "./routes.ts";

/**
 * Bring over T3 Nightly's setup: provider instances, custom models,
 * model preferences and favorites are copied from T3's settings.json into Wheelhouse's own;
 * secrets are never copied and are listed for Will to re-enter. Routes are under
 * `/api/slp-browser/adopt/*`, desktop-only.
 */
export const layer = adopt;

export const layerRoutes = routes;
