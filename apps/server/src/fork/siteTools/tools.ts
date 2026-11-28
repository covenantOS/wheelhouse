/**
 * The site-tools meta-tools (ARCHITECTURE-W2 2.4.2): the tool list stays stable while endpoints
 * are learned — `site_tools` lists what an origin offers, `site_call` invokes one by name,
 * `site_teach` turns capture on or off for a tab's origin.
 */
import {
  OrchestratorMcpFailure,
  PreviewAutomationError,
  SiteCallInput,
  SiteCallResult,
  SiteEndpoint,
  SiteTeachInput,
  SiteToolsInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { BrowserToolFailure } from "../browser/agents/errors.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { SiteTools } from "./SiteTools.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  PreviewAutomationBroker.PreviewAutomationBroker,
  AgentControl,
  AgentIdentities,
  ActionPipeline,
  SiteTools,
];

const SiteFailure = Schema.Union([
  BrowserToolFailure,
  PreviewAutomationError,
  OrchestratorMcpFailure,
]);

const everyone = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope !== undefined && (scope.thread !== undefined || scope.client !== undefined);
};

const shared = <T extends Tool.Any>(tool: T): T =>
  tool.annotate(Tool.OpenWorld, true).annotate(McpSchema.EnabledWhen, everyone) as T;

const SiteToolsTool = shared(
  Tool.make("site_tools", {
    description:
      "List the typed endpoints learned on an origin: name (call it via site_call), method, path template, args schemas, risk and verification. Capture starts only after site_teach enables it on a tab.",
    parameters: SiteToolsInput,
    success: Schema.Array(SiteEndpoint),
    failure: SiteFailure,
    dependencies,
  })
    .annotate(Tool.Title, "List site tools")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const SiteCallTool = shared(
  Tool.make("site_call", {
    description:
      "Call a learned endpoint as the site itself: in-page fetch in a tab on that origin with its cookies and CSRF, so the call is exactly what the app's own code sends. `tool` is a name from site_tools; `args` fills path slots, query and body. Reads are free; writes follow the endpoint's risk class.",
    parameters: SiteCallInput,
    success: SiteCallResult,
    failure: SiteFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Call a site endpoint")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(Tool.Idempotent, false),
);

const SiteTeachTool = shared(
  Tool.make("site_teach", {
    description:
      "Turn network capture on (enabled: true) or off for the origin of a tab you hold. While on, the browser learns that app's own API calls into site tools. Pass the tabId you were lent.",
    parameters: SiteTeachInput,
    success: Schema.Struct({ enabled: Schema.Boolean }),
    failure: SiteFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Teach this site")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

export const SiteToolsToolkit = Toolkit.make(SiteToolsTool, SiteCallTool, SiteTeachTool);

export type SiteToolsToolkit = typeof SiteToolsToolkit;
