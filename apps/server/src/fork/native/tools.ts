/**
 * Native Windows tools: list windows, snapshot a window's UIA tree,
 * act on a node, launch an allowlisted app, return a window and run a cross-app plan.
 * `native_screenshot` and the vision tools live in `../vision` because they return images.
 */
import {
  NativeActResult,
  NativeActionKind,
  NativeWindow,
  NativeWindowRef,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { CrossAppPlans } from "./plan.ts";
import { CrossAppPlan, CrossAppPlanReport } from "./planSchema.ts";
import { LaunchResult, NativeFailure, ReleaseResult, SnapshotResult } from "./results.ts";
import { NativeHost } from "./NativeHost.ts";

const nativeDependencies = [
  McpInvocationContext.McpInvocationContext,
  AgentControl,
  AgentIdentities,
  ActionPipeline,
  NativeHost,
  CrossAppPlans,
];

const everyone = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope !== undefined && (scope.thread !== undefined || scope.client !== undefined);
};

const shared = <T extends Tool.Any>(tool: T): T =>
  tool.annotate(Tool.OpenWorld, true).annotate(McpSchema.EnabledWhen, everyone) as T;

const WindowParam = NativeWindowRef.annotate({ description: "A ref from `native_windows`." });

const WindowsTool = shared(
  Tool.make("native_windows", {
    description:
      "List the top-level windows on the connected Windows PC: app, title, pid, bounds and whether the app is elevated. Elevated apps refuse every action (Windows UIPI); the refusal says so. Window refs feed every other native_* tool.",
    parameters: Schema.Struct({
      filter: Schema.optional(
        Schema.String.annotate({
          description: "Keep windows whose app or title contains this text (case-insensitive).",
        }),
      ),
    }),
    success: Schema.Array(NativeWindow),
    failure: NativeFailure,
    dependencies: nativeDependencies,
  })
    .annotate(Tool.Title, "List native windows")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const SnapshotTool = shared(
  Tool.make("native_snapshot", {
    description:
      "Compact one window's UIA tree into flat nodes (role, name, value, states, bounds) with refs like `n12`. Snapshot before acting: a ref is valid only until the next snapshot of the same window. An empty or sparse tree means a canvas or custom-drawn app; use vision_marks.",
    parameters: Schema.Struct({ window: WindowParam }),
    success: SnapshotResult,
    failure: NativeFailure,
    dependencies: nativeDependencies,
  })
    .annotate(Tool.Title, "Snapshot a native window")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const ActTool = shared(
  Tool.make("native_act", {
    description:
      "Act on a snapshot node. press, setValue, toggle, expand, select and focus run without taking the foreground and may run in parallel across windows. click and typeText use the global input mutex: one input agent at a time, and they stop and refuse when Will uses the mouse or keyboard until he hands back. Returns Done {value} or Refused {code, message}; a press or click on a control named like Save, Send, Delete or Pay is approved as that class.",
    parameters: Schema.Struct({
      window: WindowParam,
      ref: Schema.String.annotate({ description: "A node ref from `native_snapshot`." }),
      action: NativeActionKind,
      value: Schema.optional(Schema.NullOr(Schema.String)),
    }),
    success: NativeActResult,
    failure: NativeFailure,
    dependencies: nativeDependencies,
  })
    .annotate(Tool.Title, "Act on a native window")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

const LaunchTool = shared(
  Tool.make("native_launch", {
    description:
      "Launch an app from Will's allowlist (Notepad, Excel, QuickBooks Desktop, File Explorer, entries he added) and return its new window. Anything else is refused.",
    parameters: Schema.Struct({
      app: Schema.String.annotate({ description: "Allowlist entry id, label or executable name." }),
    }),
    success: LaunchResult,
    failure: NativeFailure,
    dependencies: nativeDependencies,
  })
    .annotate(Tool.Title, "Launch a native app")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

const ReleaseTool = shared(
  Tool.make("native_release", {
    description:
      "Give a window back: the ring and the Working chip go away. Leases also end after two idle minutes, when the window closes, or when Will presses Stop.",
    parameters: Schema.Struct({ window: WindowParam }),
    success: ReleaseResult,
    failure: NativeFailure,
    dependencies: nativeDependencies,
  })
    .annotate(Tool.Title, "Release a native window")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const PlanTool = shared(
  Tool.make("native_plan", {
    description:
      "Run a cross-app plan one step at a time. A step targets a native window, a Keystone tool, a file or a tab, carries its own risk class and an independent postcondition, and goes through the same approval and audit as a direct call. A failed postcondition stops the plan. With dryRun, steps of class submit or higher are recorded but never run: fill the bill, do not save it.",
    parameters: CrossAppPlan,
    success: CrossAppPlanReport,
    failure: NativeFailure,
    dependencies: nativeDependencies,
  })
    .annotate(Tool.Title, "Run a cross-app plan")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

export const NativeToolkit = Toolkit.make(
  WindowsTool,
  SnapshotTool,
  ActTool,
  LaunchTool,
  ReleaseTool,
  PlanTool,
);
export type NativeToolkit = typeof NativeToolkit;
