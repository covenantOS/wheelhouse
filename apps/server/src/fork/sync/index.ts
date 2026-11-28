import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import { layer as hubLayer } from "./SyncHub.ts";
import { layerRoutes as routes } from "./routes.ts";

/**
 * The sync hub: the headless server acts as the hub so multiple client devices converge when online.
 * Its own SQLite file is `<stateDir>/slp-browser/sync.sqlite`.
 */
export const layer = hubLayer;

/** `POST /api/slp-browser/sync/{pull,push}` from `SYNC_HTTP_ROUTES`. */
export const layerRoutes = routes;

/** No MCP tools: sync is a machine-to-machine path, never an agent action. */
export const layerTools = (_registrars: ForkToolkitRegistrars): Layer.Layer<never> => Layer.empty;
