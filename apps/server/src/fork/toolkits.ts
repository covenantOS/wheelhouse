import * as Layer from "effect/Layer";

import * as BrowserToolkit from "./browser/toolkit/index.ts";
import type { ForkToolkitRegistrars } from "./toolkitRegistrars.ts";
import * as Wave2 from "./wave2.ts";

/**
 * Every fork MCP toolkit: the wave 1 `browser_*` tools and each wave 2 lane's tools. McpHttpServer
 * registers this one layer, so lanes add tools without touching upstream files.
 */
export const layer = (registrars: ForkToolkitRegistrars) =>
  Layer.mergeAll(BrowserToolkit.layer(registrars), Wave2.layerTools(registrars));
