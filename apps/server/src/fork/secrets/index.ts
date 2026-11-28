import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import { layer as firstUseLayer } from "./FirstUse.ts";
import { layer as keystoneLayer } from "./keystone.ts";
import { layerTools as handlersLayer } from "./handlers.ts";
import { layerRoutes as routes } from "./routes.ts";
import { layer as jobsLayer } from "./SecretJobs.ts";
import { SecretsToolkit } from "./tools.ts";

export { redactSensitiveJson, sharedSecretRegistry } from "./redact.ts";

/**
 * secrets by reference. The desktop broker pulls
 * jobs over `GET /api/slp-browser/secrets/jobs`, resolves the `cred:` reference from its own
 * credential store, checks the page origin and types the value; tools here only learn "filled".
 */
export const layer = Layer.mergeAll(jobsLayer, firstUseLayer, keystoneLayer);

export const layerRoutes = routes;

/** `secret_refs`, `secret_fill`, `fill_credential`. */
export const layerTools = (registrars: ForkToolkitRegistrars) =>
  registrars.toolkit(SecretsToolkit, handlersLayer);
