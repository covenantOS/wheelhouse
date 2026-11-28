import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import * as BenchHistory from "./BenchHistory.ts";

/**
 * nightly benchmark (10.7). Its own SQLite file,
 * if it needs one, opens through `../areaDatabase.ts` as `<stateDir>/slp-browser/bench.sqlite`.
 */
export const layer = BenchHistory.layer;

/** HTTP routes, when the lane needs them. */
export const layerRoutes: Layer.Layer<never> = Layer.empty;

/** MCP tools, registered once at server start; the tool list never changes mid-session (2.2). */
export const layerTools = (_registrars: ForkToolkitRegistrars): Layer.Layer<never> => Layer.empty;
