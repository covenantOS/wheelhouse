import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import * as MissionFeed from "./MissionFeed.ts";
import * as MissionRunRegistry from "./MissionRunRegistry.ts";
import * as LocalThreadList from "./LocalThreadList.ts";
import * as MissionThumbnailRegistry from "./MissionThumbnailRegistry.ts";
import * as Routes from "./routes.ts";

export { type MissionRunRecord } from "./MissionRunRegistry.ts";

const sources = Layer.mergeAll(
  MissionRunRegistry.layer,
  LocalThreadList.layer,
  MissionThumbnailRegistry.layer,
);

export const layer = MissionFeed.layer.pipe(Layer.provideMerge(sources));

export const layerRoutes = Routes.layer;

export const layerTools = (_registrars: ForkToolkitRegistrars): Layer.Layer<never> => Layer.empty;
