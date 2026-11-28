import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";

import { layerTools as tools } from "./handlers.ts";
import { layer as modelLayer } from "./models.ts";
import { layer as runLayer } from "./RunService.ts";
import { layer as storeLayer } from "./RunStore.ts";
import { layerRoutes as routes } from "./routes.ts";
import { RunsToolkit } from "./tools.ts";

export const layer = Layer.mergeAll(Layer.provideMerge(runLayer, storeLayer), modelLayer);
export const layerRoutes = routes;
export const layerTools = (registrars: ForkToolkitRegistrars) =>
  registrars.toolkit(RunsToolkit, tools);
