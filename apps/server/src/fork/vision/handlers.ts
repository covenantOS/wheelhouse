/**
 * Handlers for the vision toolkits. A Tab scope needs a tab the caller holds, for marks as much as
 * for acting, because marks carry the tab's pixels. Stale marks come back as `Refused` values.
 */
import {
  type AgentAction,
  type NativeActResult,
  PreviewTabId,
  type VisionScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl, callerThreadId, type AgentCaller } from "../browser/agents/AgentControl.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { nativeToolRisk, nativeWindowTarget } from "../native/classify.ts";
import { refuseReadOnly, unavailable } from "../native/handlers.ts";
import { agentKeyOf, buildAction } from "../secrets/support.ts";
import { resolveCaller } from "../siteTools/caller.ts";
import { VisionImageToolkit } from "./imageTools.ts";
import { VisionToolkit } from "./tools.ts";
import { Vision } from "./VisionService.ts";

const requireHeldTab = Effect.fn("Vision.requireHeldTab")(function* (
  caller: AgentCaller,
  tabId: string,
) {
  const control = yield* AgentControl;
  const id = PreviewTabId.make(tabId);
  const tabs = yield* control.tabs(caller, {});
  const leased = tabs.items.some((item) => item.tabId === id && item.leasedToCaller);
  const owned = (yield* control.activity).backgroundTabs.some(
    (tab) => tab.tabId === id && tab.threadId === callerThreadId(caller.principal),
  );
  if (!leased && !owned)
    return yield* browserToolFailure(
      "not_lent_to_caller",
      "Vision needs a tab you hold; ask for one first.",
    );
});

const targetOf = (scope: VisionScope, app: string) =>
  scope._tag === "Tab"
    ? ({ _tag: "Tab", tabId: PreviewTabId.make(scope.tabId), origin: null } as const)
    : nativeWindowTarget(scope.window, app);

const scopeArgs = (scope: VisionScope) =>
  scope._tag === "Tab"
    ? { scope: "Tab", tab: scope.tabId }
    : { scope: scope._tag, window: scope.window };

const visionArgs = (scope: VisionScope): Record<string, unknown> => scopeArgs(scope);

export const layerImageTools = McpToolAccess.toLayer(VisionImageToolkit, {
  vision_marks: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("vision_marks");
      if (input.scope._tag === "Tab") yield* requireHeldTab(caller, input.scope.tabId);
      const pipeline = yield* ActionPipeline;
      const vision = yield* Vision;
      const built = yield* buildAction({
        caller,
        toolName: "vision_marks",
        operation: "marks",
        tabId: null,
        origin: null,
        risk: nativeToolRisk("vision_marks"),
        args: visionArgs(input.scope) as never,
      });
      const action: AgentAction = { ...built, target: targetOf(input.scope, "window") };
      return yield* pipeline.run(caller, action, () =>
        vision.marks(input.scope).pipe(Effect.mapError(unavailable)),
      );
    }),
  ),
  native_screenshot: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("native_screenshot");
      const pipeline = yield* ActionPipeline;
      const vision = yield* Vision;
      const built = yield* buildAction({
        caller,
        toolName: "native_screenshot",
        operation: "screenshot",
        tabId: null,
        origin: null,
        risk: nativeToolRisk("native_screenshot"),
        args: { window: input.window },
      });
      const action: AgentAction = { ...built, target: nativeWindowTarget(input.window, "window") };
      return yield* pipeline.run(caller, action, () =>
        vision.screenshot(input.window).pipe(Effect.mapError(unavailable)),
      );
    }),
  ),
});

export const layerTools = McpToolAccess.toLayer(VisionToolkit, {
  vision_act: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("vision_act");
      const readOnly = refuseReadOnly(caller, "click or type");
      if (readOnly !== null) return yield* readOnly;
      if (input.scope._tag === "Tab") yield* requireHeldTab(caller, input.scope.tabId);
      const pipeline = yield* ActionPipeline;
      const vision = yield* Vision;
      const built = yield* buildAction({
        caller,
        toolName: "vision_act",
        operation: `vision.${input.action}`,
        tabId: null,
        origin: null,
        risk: "input",
        args: {
          ...visionArgs(input.scope),
          capture: input.capture,
          mark: input.mark,
          action: input.action,
          chars: input.text?.length ?? 0,
        } as never,
      });
      const action: AgentAction = { ...built, target: targetOf(input.scope, "window") };
      return yield* pipeline.run(
        caller,
        action,
        (): Effect.Effect<NativeActResult, ReturnType<typeof unavailable>, never> =>
          vision
            .act(
              { agent: agentKeyOf(caller), threadId: callerThreadId(caller.principal) },
              {
                scope: input.scope,
                capture: input.capture,
                mark: input.mark,
                action: input.action,
                text: input.text ?? null,
              },
            )
            .pipe(Effect.mapError(unavailable)),
      );
    }),
  ),
});
