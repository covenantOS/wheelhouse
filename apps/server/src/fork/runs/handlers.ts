import {
  ActionStepId,
  ActionTarget,
  ActionReversibility,
  BrowserOrigin,
  RiskClass,
  type AgentAction,
  type AgentKey,
  type AgentRunId,
  type Locator,
  type PreviewAutomationOperation,
  type ReplayStep,
  type StepRecord,
  type UndoCapture,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { evaluatePostcondition } from "../../../../../packages/agent-runtime/src/verify.ts";
import type { StepObservation } from "../../../../../packages/agent-runtime/src/types.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import type { McpThreadInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import type { AgentCaller, Authorized } from "../browser/agents/AgentControl.ts";
import { BrowserToolFailure, browserToolFailure } from "../browser/agents/errors.ts";
import { resolveCaller } from "../siteTools/caller.ts";
import { make, RunService } from "./RunService.ts";
import { RunsToolkit } from "./tools.ts";

const isBrowserToolFailure = Schema.is(BrowserToolFailure);

const actionFailure = (error: unknown): BrowserToolFailure =>
  isBrowserToolFailure(error)
    ? error
    : browserToolFailure(
        "browser_unavailable",
        error instanceof Error ? error.message : String(error),
      );

const agentOf = (caller: AgentCaller): AgentKey =>
  (caller.principal._tag === "Thread"
    ? `thread:${caller.principal.threadId}`
    : `client:${caller.principal.clientId}`) as AgentKey;

const writableRun = Effect.fn("Runs.writableRun")(function* (
  runId: AgentRunId,
  tool: string,
  runs: RunService["Service"],
  allowRead = false,
) {
  const resolved = yield* resolveCaller(tool);
  if (resolved.caller.readOnly && !allowRead) {
    return yield* browserToolFailure("read_only_lease", "A read-only client cannot change runs.");
  }
  const summary = yield* runs.get(runId);
  if (summary === null || summary.agent !== agentOf(resolved.caller)) {
    return yield* browserToolFailure("no_grant", "This run belongs to another agent.");
  }
  return { ...resolved, runs, summary };
});

const observationOf = (value: unknown): StepObservation => {
  if (value && typeof value === "object" && "observation" in value) {
    return (value as { readonly observation: StepObservation }).observation;
  }
  return (value ?? {}) as StepObservation;
};

const locatorInput = (locator: Locator | null): Record<string, unknown> => {
  if (!locator) return {};
  switch (locator._tag) {
    case "Css":
      return { selector: locator.selector };
    case "RoleName":
      return { role: locator.role, name: locator.name };
    case "AriaRef":
      return { ref: locator.ref };
    case "TestId":
      return { testId: locator.testId };
    case "TextAnchor":
      return { text: locator.text };
    case "VisionMark":
      return { x: locator.x, y: locator.y };
  }
};

const executeAction = (
  runs: RunService["Service"],
  broker: PreviewAutomationBroker["Service"],
  caller: AgentCaller,
  scope: McpThreadInvocationScope,
  action: AgentAction,
  postcondition: StepRecord["postcondition"],
): Effect.Effect<StepRecord, BrowserToolFailure> =>
  runs.runAction(
    caller,
    action,
    (authorized: Authorized, next) => {
      if (next.target._tag === "Keystone") {
        // Stage 1B hook: dispatch Keystone target actions via Keystone Cloud API Anything.
        return Effect.fail(
          browserToolFailure(
            "browser_unavailable",
            "Keystone proxy was removed in Stage 1A; Stage 1B wires Keystone Cloud.",
          ),
        );
      }
      if (next.target._tag === "Tab" || next.target._tag === "None") {
        return broker
          .invoke({
            scope,
            operation: next.operation as PreviewAutomationOperation,
            input: next.argsRedacted,
            ...(authorized.tabId === undefined ? {} : { tabId: authorized.tabId }),
          })
          .pipe(Effect.mapError(actionFailure));
      }
      return Effect.fail(
        browserToolFailure("invalid_request", `Run executor does not support ${next.target._tag}.`),
      );
    },
    {
      postcondition,
      verify: (actionResult) =>
        postcondition
          ? Effect.sync(() => {
              const passed = evaluatePostcondition(postcondition, observationOf(actionResult));
              return Option.isNone(passed) ? "unchecked" : passed.value ? "passed" : "failed";
            })
          : Effect.succeed("unchecked" as const),
    },
  );

const makeUndoAdapter = (
  broker: PreviewAutomationBroker["Service"],
  scope: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]["scope"],
) => ({
  action: (original: StepRecord, capture: UndoCapture): AgentAction => ({
    stepId: ActionStepId.make(`undo:${SecureRandom.uuidV4Unsafe()}`),
    runId: original.action.runId,
    agent: original.action.agent,
    toolName: capture._tag === "Url" ? "browser_navigate" : "browser_fill",
    operation: "undo",
    target: original.action.target,
    risk: capture._tag === "Url" ? "navigate" : "input",
    reversibility: "reversible",
    argsRedacted: {},
    preview: null,
    declaredOrigins: original.action.declaredOrigins,
    requestedAt: DateTime.formatIso(DateTime.nowUnsafe()),
  }),
  execute: (capture: UndoCapture, authorized: Authorized) => {
    if (capture._tag === "Url") {
      return broker
        .invoke({
          scope,
          operation: "navigate",
          input: { url: capture.url },
          tabId: authorized.tabId ?? capture.tabId,
        })
        .pipe(Effect.mapError(actionFailure));
    }
    if (capture._tag === "FormValues") {
      return Effect.forEach(capture.fields, (field) =>
        broker
          .invoke({
            scope,
            operation: "type",
            input: { selector: field.locator, text: field.value, clear: true },
            tabId: authorized.tabId ?? capture.tabId,
          })
          .pipe(Effect.mapError(actionFailure)),
      ).pipe(Effect.asVoid);
    }
    return Effect.fail(
      browserToolFailure(
        "invalid_request",
        `Undo ${capture._tag} needs its original site or native tool.`,
      ),
    );
  },
});

const decodeTarget = Schema.decodeUnknownEffect(ActionTarget);
const decodeRisk = Schema.decodeUnknownEffect(RiskClass);
const decodeReversibility = Schema.decodeUnknownEffect(ActionReversibility);
const decodeOrigins = Schema.decodeUnknownEffect(Schema.Array(BrowserOrigin));

const replayAction = (
  runId: AgentAction["runId"],
  agent: AgentKey,
  step: ReplayStep,
  locator: Locator | null,
) => {
  const args = { ...step.args, ...locatorInput(locator) };
  return Effect.all({
    target: decodeTarget(args.__target),
    risk: decodeRisk(args.__risk),
    reversibility: decodeReversibility(args.__reversibility),
    declaredOrigins: decodeOrigins(args.__declaredOrigins),
  }).pipe(
    Effect.map(
      (record) =>
        ({
          stepId: ActionStepId.make(`replay:${SecureRandom.uuidV4Unsafe()}`),
          runId,
          agent,
          toolName: step.toolName,
          operation: step.operation,
          target: record.target,
          risk: record.risk,
          reversibility: record.reversibility,
          argsRedacted: args,
          preview: null,
          declaredOrigins: record.declaredOrigins,
          requestedAt: DateTime.formatIso(DateTime.nowUnsafe()),
        }) satisfies AgentAction,
    ),
    Effect.mapError(actionFailure),
  );
};

const handlers = Effect.gen(function* () {
  const runs = yield* make;
  const broker = yield* PreviewAutomationBroker;
  const provided = McpToolAccess.reads;

  return {
    plan_set: provided((input) =>
      Effect.flatMap(writableRun(input.runId, "plan_set", runs), ({ runs }) =>
        runs.setPlan(input.runId, input.steps),
      ),
    ),
    plan_step_done: provided((input) =>
      Effect.gen(function* () {
        const { runs: owned } = yield* writableRun(input.runId, "plan_step_done", runs);
        const steps = yield* owned.steps(input.runId);
        const step = steps.find((entry) => entry.action.stepId === input.stepId);
        if (!step) return false;
        yield* owned.appendStep(input.runId, step);
        return true;
      }),
    ),
    run_action: provided((input) =>
      Effect.gen(function* () {
        if (input.action.runId === null) {
          return yield* browserToolFailure("invalid_request", "Run actions need action.runId.");
        }
        const {
          caller,
          scope,
          runs: owned,
        } = yield* writableRun(input.action.runId, "run_action", runs, true);
        if (caller.readOnly && input.action.risk !== "read") {
          return yield* browserToolFailure(
            "read_only_lease",
            "Read-only clients cannot run writes.",
          );
        }
        return yield* executeAction(
          owned,
          broker,
          caller,
          scope,
          input.action,
          input.postcondition,
        ).pipe(Effect.mapError(actionFailure));
      }),
    ),
    run_control: provided((input) =>
      Effect.flatMap(writableRun(input.runId, "run_control", runs), ({ runs }) =>
        runs.control(input.runId, input.control),
      ),
    ),
    run_receipt: provided((input) => runs.receipt(input.runId)),
    undo_run_step: provided((input) =>
      Effect.gen(function* () {
        const { caller, scope } = yield* resolveCaller("undo_run_step");
        if (caller.readOnly) {
          return yield* browserToolFailure(
            "read_only_lease",
            "Read-only clients cannot undo writes.",
          );
        }
        return yield* runs.undo(caller, input.stepId, makeUndoAdapter(broker, scope));
      }),
    ),
    run_make_replay: provided((input) =>
      Effect.flatMap(writableRun(input.runId, "run_make_replay", runs), ({ runs }) =>
        runs.makeReplay(input.runId),
      ),
    ),
    replay_find: provided((input) =>
      Effect.map(
        runs.findReplay(input.origin, input.intent, input.slots ?? {}),
        (match) => match?.script ?? null,
      ),
    ),
    replay_run: provided((input) =>
      Effect.gen(function* () {
        const script = yield* runs.getScript(input.scriptId);
        if (!script) return yield* browserToolFailure("invalid_request", "Unknown replay.");
        const original = script.sourceRunId ? yield* runs.get(script.sourceRunId) : null;
        if (!original) return yield* browserToolFailure("no_grant", "Replay needs its source run.");
        const { caller, scope } = yield* writableRun(original.runId, "replay_run", runs, true);
        const agent = original.agent;
        if (caller.readOnly && script.steps.some((step) => step.args.__risk !== "read")) {
          return yield* browserToolFailure("read_only_lease", "This replay contains a write.");
        }
        const replayRun = yield* runs.start({
          parentRunId: original?.runId ?? null,
          title: `Replay: ${script.intent}`,
          agent,
          machine: original?.machine ?? "pc",
          environmentId: scope.environmentId,
          threadId: scope.thread.threadId,
          declaredOrigins: [script.origin],
          plan: script.steps.map((step) => ({
            title: step.operation,
            target: { _tag: "None" as const },
            postcondition: step.postcondition,
          })),
        });
        const execution = Effect.fn("Runs.replayStep")(function* (
          step: ReplayStep,
          locator: Locator | null,
        ) {
          const action = yield* replayAction(replayRun.runId, agent, step, locator);
          const record = yield* executeAction(
            runs,
            broker,
            caller,
            scope,
            action,
            step.postcondition,
          ).pipe(
            Effect.catch((error) =>
              Effect.logError("Replay step failed", error).pipe(Effect.as(null)),
            ),
          );
          return record?.outcome._tag === "Succeeded" && record.outcome.verification === "passed";
        });
        const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
        const outcome = yield* runs.replay(input.scriptId, input.slots, {
          execute: (step, locator) => runPromise(execution(step, locator)),
          resnapshot: () => runPromise(Effect.sleep("1500 millis")),
        });
        yield* runs.finish(replayRun.runId, outcome.passed ? "finished" : "failed");
        return outcome;
      }),
    ),
    manual_read: provided((input) => runs.manual(input.origin)),
    manual_edit: provided((input) =>
      Effect.flatMap(resolveCaller("manual_edit"), ({ caller }) =>
        caller.readOnly
          ? Effect.fail(
              browserToolFailure("read_only_lease", "A read-only client cannot change runs."),
            )
          : Effect.as(runs.editManual(input), { ok: true }),
      ),
    ),
    run_draft_sop: provided((input) =>
      Effect.flatMap(writableRun(input.runId, "run_draft_sop", runs), ({ runs }) =>
        runs.draftSop(input.runId),
      ),
    ),
  } satisfies McpToolAccess.Handlers<typeof RunsToolkit.tools>;
});

export const layerTools = McpToolAccess.toLayer(RunsToolkit, handlers);
