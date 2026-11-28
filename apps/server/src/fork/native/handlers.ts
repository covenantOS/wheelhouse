/**
 * Handlers for the native toolkit: resolve the caller, run each call through `ActionPipeline`
 * with its own risk class, and hand the host's refusals back as values the model can act on.
 */
import {
  type AgentAction,
  type NativeActResult,
  type Postcondition,
  type VerificationResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { callerThreadId, type AgentCaller } from "../browser/agents/AgentControl.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { agentKeyOf, buildAction } from "../secrets/support.ts";
import { resolveCaller } from "../siteTools/caller.ts";
import {
  nativeActRisk,
  nativeToolRisk,
  nativeTransactionTerms,
  nativeWindowTarget,
} from "./classify.ts";
import { NativeHost, type NativeCommandFailed, type NativeHostUnavailable } from "./NativeHost.ts";
import { actOnNode, launchApp, listWindows, readNodeValue, snapshotWindow } from "./nativeOps.ts";
import { CrossAppPlans, PlanPortsService } from "./plan.ts";
import { NativeToolkit } from "./tools.ts";

export const unavailable = (error: NativeHostUnavailable | NativeCommandFailed) =>
  browserToolFailure("browser_unavailable", error.message);

const claimantOf = (caller: AgentCaller) => ({
  agent: agentKeyOf(caller),
  threadId: callerThreadId(caller.principal),
});

export const refuseReadOnly = (caller: AgentCaller, what: string) =>
  caller.readOnly
    ? browserToolFailure(
        "read_only_lease",
        `This client was approved for read-only access; it cannot ${what}.`,
      )
    : null;

const handlers = {
  native_windows: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("native_windows");
      const pipeline = yield* ActionPipeline;
      const action = yield* buildAction({
        caller,
        toolName: "native_windows",
        operation: "windows",
        tabId: null,
        origin: null,
        risk: nativeToolRisk("native_windows"),
        args: { filter: input.filter ?? null },
      });
      const needle = input.filter?.trim().toLowerCase() ?? "";
      return yield* pipeline.run(caller, action, () =>
        listWindows().pipe(
          Effect.map((windows) =>
            needle === ""
              ? windows
              : windows.filter(
                  (w) =>
                    w.app.toLowerCase().includes(needle) || w.title.toLowerCase().includes(needle),
                ),
          ),
          Effect.mapError(unavailable),
        ),
      );
    }),
  ),

  native_snapshot: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("native_snapshot");
      const pipeline = yield* ActionPipeline;
      const built = yield* buildAction({
        caller,
        toolName: "native_snapshot",
        operation: "snapshot",
        tabId: null,
        origin: null,
        risk: nativeToolRisk("native_snapshot"),
        args: { window: input.window },
      });
      const action: AgentAction = { ...built, target: nativeWindowTarget(input.window, "window") };
      return yield* pipeline.run(caller, action, () =>
        snapshotWindow(input.window).pipe(Effect.mapError(unavailable)),
      );
    }),
  ),

  native_act: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("native_act");
      const readOnly = refuseReadOnly(caller, "drive native apps");
      if (readOnly !== null) return yield* readOnly;
      const pipeline = yield* ActionPipeline;
      const host = yield* NativeHost;
      const known = yield* host.nodeOf(input.window, input.ref);
      const app =
        known?.context.app ??
        (yield* host.leases).find((lease) => lease.window === input.window)?.app ??
        "window";
      const risk = nativeActRisk(input.action, known?.node.name ?? null, known?.context);
      const transaction = risk === "money" ? nativeTransactionTerms(known?.context) : null;
      if (risk === "money" && transaction === null)
        return yield* browserToolFailure(
          "browser_unavailable",
          "No payment terms or dialog text are readable at this control. Review and complete this payment yourself.",
        );
      const value = input.value ?? null;
      const built = yield* buildAction({
        caller,
        toolName: "native_act",
        operation: `act.${input.action}`,
        tabId: null,
        origin: null,
        risk,
        args: {
          window: input.window,
          ref: input.ref,
          action: input.action,
          control: known?.node.name ?? null,
          ...(transaction === null ? {} : { transaction }),
          chars: value === null ? 0 : value.length,
        },
      });
      const action: AgentAction = { ...built, target: nativeWindowTarget(input.window, app) };
      const bounds = known?.node.bounds ?? null;
      const writesValue = input.action === "setValue" && value !== null;
      const postcondition: Postcondition | null = writesValue
        ? { _tag: "NativeValue", window: input.window, ref: input.ref, equals: value }
        : null;
      return yield* pipeline.run(
        caller,
        action,
        () =>
          actOnNode(claimantOf(caller), {
            window: input.window,
            ref: input.ref,
            action: input.action,
            value,
            ...(risk === "money" && transaction !== null
              ? { moneyApproval: { actionId: action.stepId, terms: transaction } }
              : {}),
          }).pipe(Effect.mapError(unavailable)),
        {
          postcondition,
          ghostTarget:
            bounds === null
              ? null
              : {
                  ...bounds,
                  label: known?.node.name ?? input.ref,
                  ...(input.action === "typeText" || input.action === "setValue"
                    ? { typedText: value ?? "" }
                    : {}),
                },
          ...(postcondition === null
            ? {}
            : {
                verify: (result: NativeActResult) =>
                  result._tag !== "Done"
                    ? Effect.succeed<VerificationResult>("unchecked")
                    : readNodeValue(input.window, input.ref).pipe(
                        Effect.map((read): VerificationResult => {
                          if (read === null) return "unchecked";
                          return read === value ? "passed" : "failed";
                        }),
                        Effect.mapError(unavailable),
                      ),
              }),
        },
      );
    }),
  ),

  native_launch: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("native_launch");
      const readOnly = refuseReadOnly(caller, "launch apps");
      if (readOnly !== null) return yield* readOnly;
      const pipeline = yield* ActionPipeline;
      const action = yield* buildAction({
        caller,
        toolName: "native_launch",
        operation: "launch",
        tabId: null,
        origin: null,
        risk: nativeToolRisk("native_launch"),
        args: { app: input.app },
      });
      return yield* pipeline.run(caller, action, () =>
        launchApp(input.app).pipe(Effect.mapError(unavailable)),
      );
    }),
  ),

  native_release: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("native_release");
      const pipeline = yield* ActionPipeline;
      const host = yield* NativeHost;
      const built = yield* buildAction({
        caller,
        toolName: "native_release",
        operation: "release",
        tabId: null,
        origin: null,
        risk: nativeToolRisk("native_release"),
        args: { window: input.window },
      });
      const action: AgentAction = { ...built, target: nativeWindowTarget(input.window, "window") };
      return yield* pipeline.run(caller, action, () =>
        Effect.gen(function* () {
          const held = (yield* host.leases).find(
            (lease) => lease.window === input.window && lease.agent === agentKeyOf(caller),
          );
          if (held === undefined) return { released: false };
          yield* host.releaseWindow(input.window);
          return { released: true };
        }),
      );
    }),
  ),

  native_plan: McpToolAccess.reads((plan) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("native_plan");
      const readOnly = refuseReadOnly(caller, "run plans that write");
      if (readOnly !== null) return yield* readOnly;
      const plans = yield* CrossAppPlans;
      const ports = yield* PlanPortsService;
      return yield* plans.run(caller, plan, ports);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof NativeToolkit.tools>;

export const layerTools = McpToolAccess.toLayer(NativeToolkit, handlers);
