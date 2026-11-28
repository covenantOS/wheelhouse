import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "../toolkitRegistrars.ts";
import * as ActionPipeline from "./ActionPipeline.ts";
import * as ApprovalLedger from "./ApprovalLedger.ts";
import * as ApprovalRoutes from "./routes.ts";

export const layer = ActionPipeline.layer.pipe(Layer.provideMerge(ApprovalLedger.layer));

export const layerRoutes = ApprovalRoutes.layer;

/** MCP tools, registered once at server start; the tool list never changes mid-session (2.2). */
export const layerTools = (_registrars: ForkToolkitRegistrars): Layer.Layer<never> => Layer.empty;
