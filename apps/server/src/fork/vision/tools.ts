/**
 * `vision_act`: click or type at a numbered mark from `vision_marks`.
 * The marks and `native_screenshot` return images, so they are registered in `./imageTools.ts`.
 */
import { NativeActResult, VisionScope } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { NativeHost } from "../native/NativeHost.ts";
import { NativeFailure } from "../native/results.ts";
import { Vision } from "./VisionService.ts";

export const visionDependencies = [
  McpInvocationContext.McpInvocationContext,
  AgentControl,
  AgentIdentities,
  ActionPipeline,
  NativeHost,
  Vision,
];

const everyone = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope !== undefined && (scope.thread !== undefined || scope.client !== undefined);
};

export const sharedVision = <T extends Tool.Any>(tool: T): T =>
  tool.annotate(Tool.OpenWorld, true).annotate(McpSchema.EnabledWhen, everyone) as T;

export const VisionScopeParam = VisionScope.annotate({
  description:
    "Tab {tabId} for a tab you hold, Window {window} for a native window, Region {window, box} for part of one.",
});

const VisionActTool = sharedVision(
  Tool.make("vision_act", {
    description:
      "Click, double-click or type at a mark from the latest vision_marks of the same scope, passing that call's `capture` number. Marks from an older capture, from before the window moved or the page scrolled, or that no longer exist are refused; take fresh marks and retry. Native input takes the global input mutex and stops while Will uses the mouse or keyboard.",
    parameters: Schema.Struct({
      scope: VisionScopeParam,
      capture: Schema.Int.annotate({ description: "The `capture` number from vision_marks." }),
      mark: Schema.Int.annotate({ description: "A mark id from that capture." }),
      action: Schema.Literals(["click", "doubleClick", "type"]),
      text: Schema.optional(Schema.NullOr(Schema.String)),
    }),
    success: NativeActResult,
    failure: NativeFailure,
    dependencies: visionDependencies,
  })
    .annotate(Tool.Title, "Act on a vision mark")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

export const VisionToolkit = Toolkit.make(VisionActTool);
export type VisionToolkit = typeof VisionToolkit;
