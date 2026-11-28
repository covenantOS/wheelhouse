/**
 * set-of-marks over tabs, native windows and
 * regions, and `vision_act` on a mark. The desktop composes the marks and draws the grid.
 */
import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import { layerImageTools, layerTools as handlersLayer } from "./handlers.ts";
import { registerVisionImageTools } from "./imageTools.ts";
import { VisionToolkit } from "./tools.ts";
import { layer as visionLayer } from "./VisionService.ts";

export const layer = visionLayer;
export const layerRoutes = Layer.empty;

export const layerTools = (registrars: ForkToolkitRegistrars) =>
  Layer.mergeAll(
    registrars.toolkit(VisionToolkit, handlersLayer),
    registrars.image(registerVisionImageTools(), layerImageTools),
  );

export { Vision } from "./VisionService.ts";
