import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as AgentControl from "./browser/agents/AgentControl.ts";
import * as AgentStore from "./browser/agents/AgentStore.ts";
import * as AuditFallback from "./browser/agents/AuditFallback.ts";
import * as AgentIdentities from "./browser/agents/identities.ts";
import * as AgentPorts from "./browser/agents/ports.ts";
import * as Routes from "./browser/routes.ts";
import * as PageActions from "./browser/toolkit/pageActions.ts";
import * as KeystoneLane from "./keystone/index.ts";
import * as Wave2 from "./wave2.ts";

/**
 * Fork services the `/mcp` tools and `/api/slp-browser/*` routes share (leases, grants,
 * identities, audit), plus the identity step McpOAuth runs after each approval.
 */
const layerAgentServices = AgentIdentities.layerApprovalStep.pipe(
  Layer.provideMerge(AgentIdentities.layer),
  Layer.provideMerge(AgentControl.layer.pipe(Layer.provide(AgentPorts.layerLivePorts))),
  Layer.provideMerge(Layer.mergeAll(AgentStore.layer, AuditFallback.layer, KeystoneLane.layer)),
);

/**
 * Wave 2 lane services, built on agent control (the action pipeline wraps `AgentControl.guard`),
 * plus the page gate every `browser_*` and `preview_*` write runs through.
 */
export const layerServices = PageActions.layer.pipe(
  Layer.provideMerge(Wave2.layerServices.pipe(Layer.provideMerge(layerAgentServices))),
);

/**
 * HTTP routes under `SLP_BROWSER_HTTP_PREFIX`, plus each wave 2 lane's route group. Wave 2
 * handlers read their services per request, so the router hands them `layerServices` and the
 * preview broker: server.ts builds both first in the same build, and the router's build finds them
 * in the memo map, so routes, tools and background work share one instance of every service.
 */
export const layerRoutes = Layer.mergeAll(
  Routes.layer,
  Wave2.layerRoutes.pipe(
    HttpRouter.provideRequest(
      layerServices.pipe(Layer.provideMerge(PreviewAutomationBroker.layer)),
    ),
  ),
);
