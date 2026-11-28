/**
 * The cross-app plan executor: each step goes through ActionPipeline with a risk class the agent
 * can raise but never lower and its own postcondition; a failed check stops the plan; a dry run
 * records steps of class submit or higher without running them.
 */
import {
  type ActionTarget,
  type NativeActionKind,
  type NativeWindowRef,
  type Postcondition,
  type RiskClass,
  type VerificationResult,
  riskRank,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { type AgentCaller, callerThreadId } from "../browser/agents/AgentControl.ts";
import { BrowserToolFailure } from "../browser/agents/errors.ts";
import { agentKeyOf, buildAction } from "../secrets/support.ts";
import { nativeActRisk, nativeTransactionTerms, type NativeTransactionTerms } from "./classify.ts";
import { NativeHost } from "./NativeHost.ts";
import { actOnNode, launchApp, readNodeValue, snapshotWindow } from "./nativeOps.ts";
import type {
  CrossAppPlan,
  CrossAppPlanReport,
  CrossAppStep,
  CrossAppStepReport,
} from "./planSchema.ts";

export class PlanStepFailed extends Schema.TaggedError<PlanStepFailed>()("PlanStepFailed", {
  stepId: Schema.String,
  message: Schema.String,
}) {}

export interface PlanStepContext {
  readonly caller: AgentCaller;
  readonly step: CrossAppStep;
}

export type PlanStepRunner = (context: PlanStepContext) => Effect.Effect<unknown, PlanStepFailed>;

export interface PlanPorts {
  readonly keystone?: PlanStepRunner;
  readonly tab?: PlanStepRunner;
  readonly read?: PlanStepRunner;
}

const READ_WORDS = /^(read|get|list|search|find|summary|status|report|stat|exists)$/i;
const PEOPLE_TOOLS = /(^|_)(send|reply|forward|invite)(_|$)/i;
const MONEY_TOOLS = /(^|_)(pay|payment|charge|invoice|subscription|refund|buy)(_|$)/i;
const SUBMIT_TOOLS = /(^|_)(log|create|update|write|save|post|add|complete|move|set|book)(_|$)/i;
const DESTRUCTIVE_TOOLS = /(^|_)(delete|remove|revoke|erase)(_|$)/i;

const toolRisk = (tool: string): RiskClass => {
  if (MONEY_TOOLS.test(tool) && !tool.split("_").some((part) => READ_WORDS.test(part)))
    return "money";
  if (PEOPLE_TOOLS.test(tool)) return "people";
  if (DESTRUCTIVE_TOOLS.test(tool)) return "destructive";
  if (SUBMIT_TOOLS.test(tool)) return "submit";
  return tool.split("_").some((part) => READ_WORDS.test(part)) ? "read" : "submit";
};

const nativeKind = (step: CrossAppStep): NativeActionKind | null => {
  const [, kind] = step.operation.split(".");
  const named = kind ?? (typeof step.args["action"] === "string" ? step.args["action"] : null);
  return named === null ? null : (named as NativeActionKind);
};

const stepRef = (step: CrossAppStep): string | null =>
  typeof step.args["ref"] === "string" ? step.args["ref"] : null;

const classifyStep = Effect.fn("CrossAppPlans.classify")(function* (step: CrossAppStep) {
  const target = step.target;
  let classified: RiskClass;
  switch (target._tag) {
    case "NativeWindow": {
      const op = step.operation.split(".")[0];
      if (op === "act") {
        const ref = stepRef(step);
        const host = yield* NativeHost;
        const known = ref === null ? null : yield* host.nodeOf(target.window, ref);
        classified = nativeActRisk(
          nativeKind(step) ?? "click",
          known?.node.name ?? null,
          known?.context,
        );
      } else {
        classified = op === "launch" ? "input" : "read";
      }
      break;
    }
    case "Keystone":
      classified = toolRisk(target.tool);
      break;
    case "File":
      classified = /delete|remove/.test(step.operation)
        ? "destructive"
        : /save|write|move|copy/.test(step.operation)
          ? "input"
          : "read";
      break;
    case "Tab":
    case "SiteTool":
      classified = "input";
      break;
    case "SlpApp":
    case "None":
      classified = "read";
      break;
  }
  const declared = step.risk;
  return declared !== undefined && riskRank(declared) > riskRank(classified)
    ? declared
    : classified;
});

export class PlanPortsService extends Context.Reference<PlanPorts>(
  "t3/fork/native/plan/PlanPorts",
  {
    defaultValue: () => ({}),
  },
) {}

export class CrossAppPlans extends Context.Service<
  CrossAppPlans,
  {
    readonly run: (
      caller: AgentCaller,
      plan: CrossAppPlan,
      ports?: PlanPorts,
    ) => Effect.Effect<CrossAppPlanReport, BrowserToolFailure>;
  }
>()("t3/fork/native/plan/CrossAppPlans") {}

const DRY_RUN_FLOOR = riskRank("submit");

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const isToolFailure = Schema.is(BrowserToolFailure);

const failureText = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error
    ? String((error as { message: unknown }).message)
    : "The step failed.";

export const layer = Layer.effect(
  CrossAppPlans,
  Effect.gen(function* () {
    const pipeline = yield* ActionPipeline;
    const host = yield* NativeHost;
    const files = yield* FileSystem.FileSystem;

    const stepFailure = (step: CrossAppStep, message: string) =>
      new PlanStepFailed({ stepId: step.id, message });

    const runNative = Effect.fn("CrossAppPlans.native")(function* (
      caller: AgentCaller,
      step: CrossAppStep,
      target: Extract<ActionTarget, { _tag: "NativeWindow" }>,
      moneyApproval: { actionId: string; terms: NativeTransactionTerms } | null,
    ) {
      const op = step.operation.split(".")[0];
      const window: NativeWindowRef = target.window;
      const claimant = { agent: agentKeyOf(caller), threadId: callerThreadId(caller.principal) };
      switch (op) {
        case "snapshot": {
          const snap = yield* snapshotWindow(window);
          if ("_tag" in snap) return yield* stepFailure(step, `${snap.code}: ${snap.message}`);
          return {
            generation: snap.generation,
            nodes: snap.nodes.length,
            truncated: snap.truncated,
          };
        }
        case "act": {
          const ref = stepRef(step);
          const kind = nativeKind(step);
          if (ref === null || kind === null)
            return yield* stepFailure(step, "native act needs args.ref and an action.");
          const result = yield* actOnNode(claimant, {
            window,
            ref,
            action: kind,
            value: typeof step.args["value"] === "string" ? step.args["value"] : null,
            ...(moneyApproval === null ? {} : { moneyApproval }),
          });
          if (result._tag === "Refused")
            return yield* stepFailure(step, `${result.code}: ${result.message}`);
          return { value: result.value };
        }
        case "read": {
          const ref = stepRef(step);
          if (ref === null) return yield* stepFailure(step, "native read needs args.ref.");
          return { value: yield* readNodeValue(window, ref) };
        }
        case "launch": {
          const query = typeof step.args["app"] === "string" ? step.args["app"] : null;
          if (query === null) return yield* stepFailure(step, "native launch needs args.app.");
          const launched = yield* launchApp(query);
          if ("window" in launched) return { window: launched.window.ref };
          return yield* stepFailure(step, `${launched.code}: ${launched.message}`);
        }
        default:
          return yield* stepFailure(step, `Unsupported native operation ${step.operation}.`);
      }
    });

    const runFile = Effect.fn("CrossAppPlans.file")(function* (
      caller: AgentCaller,
      step: CrossAppStep,
      target: Extract<ActionTarget, { _tag: "File" }>,
      ports: PlanPorts,
    ) {
      const op = step.operation.replace(/^file\./, "");
      if (op === "exists" || op === "stat") {
        const info = yield* files
          .stat(target.path)
          .pipe(Effect.mapError(() => stepFailure(step, `File not found: ${target.path}`)));
        return { exists: true, bytes: Number(info.size) };
      }
      if (op === "read" && ports.read !== undefined) return yield* ports.read({ caller, step });
      if (op === "read") {
        const text = yield* files
          .readFileString(target.path)
          .pipe(Effect.mapError(() => stepFailure(step, `Cannot read ${target.path}`)));
        return { text: text.slice(0, 20_000) };
      }
      return yield* stepFailure(step, `Unsupported file operation ${step.operation}.`);
    });

    const portFor = (
      step: CrossAppStep,
      port: PlanStepRunner | undefined,
      kind: string,
    ): PlanStepRunner =>
      port ??
      (() =>
        Effect.fail(
          stepFailure(step, `${kind} steps need a runner the composition has not wired yet.`),
        ));

    const verify = Effect.fn("CrossAppPlans.verify")(function* (
      caller: AgentCaller,
      post: Postcondition,
      ports: PlanPorts,
    ) {
      switch (post._tag) {
        case "NativeValue": {
          const value = yield* readNodeValue(post.window, post.ref).pipe(
            Effect.orElseSucceed(() => null),
          );
          return (value === post.equals ? "passed" : "failed") satisfies VerificationResult;
        }
        case "FileExists": {
          const info = yield* files.stat(post.path).pipe(Effect.option);
          return (
            info._tag === "Some" && Number(info.value.size) >= post.minBytes ? "passed" : "failed"
          ) satisfies VerificationResult;
        }
        case "KeystoneValue": {
          if (ports.keystone === undefined) return "unchecked" as const;
          const out = yield* ports
            .keystone({
              caller,
              step: {
                id: "verify",
                title: "verify",
                target: { _tag: "Keystone", tool: post.tool, client: null },
                operation: `keystone.${post.tool}`,
                args: post.args,
              },
            })
            .pipe(Effect.option);
          if (out._tag === "None") return "unchecked" as const;
          const field =
            typeof out.value === "object" && out.value !== null
              ? (out.value as Record<string, unknown>)[post.field]
              : undefined;
          return sameJson(field, post.equals) ? ("passed" as const) : ("failed" as const);
        }
        default:
          return "unchecked" as const;
      }
    });

    const runStep = Effect.fn("CrossAppPlans.step")(function* (
      caller: AgentCaller,
      step: CrossAppStep,
      risk: RiskClass,
      ports: PlanPorts,
    ) {
      const post = step.postcondition ?? null;
      const transaction =
        risk === "money" && step.target._tag === "NativeWindow"
          ? nativeTransactionTerms(
              (yield* host.nodeOf(step.target.window, stepRef(step) ?? ""))?.context,
            )
          : null;
      if (risk === "money" && step.target._tag === "NativeWindow" && transaction === null)
        return yield* stepFailure(
          step,
          "No payment terms or dialog text are readable at this control.",
        );
      const built = yield* buildAction({
        caller,
        toolName: "native_plan",
        operation: step.operation,
        tabId: null,
        origin: null,
        risk,
        args: {
          step: step.id,
          title: step.title,
          ...(transaction === null ? {} : { transaction }),
        },
      });
      const action = { ...built, target: step.target, risk };
      let verification: VerificationResult = "unchecked";
      const output = yield* pipeline.run(
        caller,
        action,
        () => {
          const target = step.target;
          switch (target._tag) {
            case "NativeWindow":
              return runNative(
                caller,
                step,
                target,
                risk === "money" && transaction !== null
                  ? { actionId: action.stepId, terms: transaction }
                  : null,
              );
            case "File":
              return runFile(caller, step, target, ports);
            case "Keystone":
              return portFor(step, ports.keystone, "Keystone")({ caller, step });
            case "Tab":
            case "SiteTool":
              return portFor(step, ports.tab, "Tab")({ caller, step });
            case "SlpApp":
            case "None":
              return Effect.fail(stepFailure(step, `A ${target._tag} step cannot run in a plan.`));
          }
        },
        {
          postcondition: post,
          ...(post === null
            ? {}
            : {
                verify: () =>
                  verify(caller, post, ports).pipe(
                    Effect.tap((result) =>
                      Effect.sync(() => {
                        verification = result;
                      }),
                    ),
                  ),
              }),
        },
      );
      return { output, verification };
    });

    const run = Effect.fn("CrossAppPlans.run")(function* (
      caller: AgentCaller,
      plan: CrossAppPlan,
      ports: PlanPorts = {},
    ) {
      const reports: CrossAppStepReport[] = [];
      let stoppedAt: string | null = null;
      for (const step of plan.steps) {
        const risk = yield* classifyStep(step);
        const base = { stepId: step.id, title: step.title, risk };
        if (plan.dryRun && riskRank(risk) >= DRY_RUN_FLOOR) {
          reports.push({
            ...base,
            outcome: "dry-run",
            verification: "unchecked",
            output: null,
            error: null,
          });
          continue;
        }
        const outcome = yield* runStep(caller, step, risk, ports).pipe(
          Effect.map(({ output, verification }): CrossAppStepReport => ({
            ...base,
            outcome: "done",
            verification,
            output: output ?? null,
            error: null,
          })),
          Effect.catch((error) =>
            Effect.succeed<CrossAppStepReport>({
              ...base,
              outcome: isToolFailure(error) ? "refused" : "failed",
              verification: "unchecked",
              output: null,
              error: failureText(error),
            }),
          ),
        );
        reports.push(outcome);
        const broken = outcome.outcome !== "done" || outcome.verification === "failed";
        if (broken && step.optional !== true) {
          stoppedAt = step.id;
          break;
        }
      }
      return { title: plan.title, dryRun: plan.dryRun, stoppedAt, steps: reports };
    });

    return CrossAppPlans.of({
      run: Effect.fn("CrossAppPlans.runWithHost")((caller, plan, ports) =>
        run(caller, plan, ports).pipe(Effect.provideService(NativeHost, host)),
      ),
    });
  }),
);
