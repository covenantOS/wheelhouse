import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import * as KeystoneRoutes from "./routes.ts";
import * as KeystoneStore from "./store.ts";

export const layer = KeystoneStore.layer;
export const layerRoutes = KeystoneRoutes.layer;
export const layerTools = (_registrars: ForkToolkitRegistrars): Layer.Layer<never> => Layer.empty;
