import type { AgentAction, AgentRunId, RunSummary, StepRecord } from "@t3tools/contracts";
import { ThreadId } from "@t3tools/contracts";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Clock } from "effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "@effect/vitest";

import type { ActionPipelineService } from "../actions/ActionPipeline.ts";
import type { AgentCaller } from "../browser/agents/AgentControl.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import * as Stream from "effect/Stream";
import { layerMemory as approvalLedgerLayer } from "../actions/ApprovalLedger.ts";
import { makeRunRegistry, MissionRunRegistry } from "../mission/MissionRunRegistry.ts";
import { layer as runServiceLayer, RunService } from "./RunService.ts";
import { openForTest as storeLayer, RunStore } from "./RunStore.ts";

const runId = "run-fixture" as AgentRunId;
const summaryInput = {
  runId,
  title: "Create the fixture",
  agent: "persona:fixture" as RunSummary["agent"],
  machine: "pc" as const,
  environmentId: "env-fixture" as RunSummary["environmentId"],
  threadId: null,
  declaredOrigins: ["https://fixture.test"],
  plan: [
    {
      title: "Save the fixture",
      target: { _tag: "Tab", tabId: "tab-1", origin: "https://fixture.test" },
      postcondition: { _tag: "ElementState", locator: "#ok", state: "visible" },
    },
  ],
} as const;

const action: AgentAction = {
  stepId: "step-save" as AgentAction["stepId"],
  runId,
  agent: "persona:fixture" as AgentAction["agent"],
  toolName: "browser_click",
  operation: "click",
  target: { _tag: "Tab", tabId: "tab-1" as never, origin: "https://fixture.test" },
  risk: "submit",
  reversibility: "reversible",
  argsRedacted: {
    url: "https://fixture.test/form?customer={customer_id}",
    locators: [
      { _tag: "Css", selector: "#save" },
      { _tag: "RoleName", role: "button", name: "Save" },
    ],
    modelUsage: {
      providerInstanceId: "pi",
      model: "morph/morph-dsv41flash-1017",
      inputTokens: 1_000,
      cachedInputTokens: 750,
      outputTokens: 80,
      calls: 1,
      ceilingHitRate: 0.75,
    },
  },
  preview: { summary: "Save the fixture", recipients: [], body: null, amount: null, target: null },
  declaredOrigins: ["https://fixture.test"],
  requestedAt: "2026-11-17T12:00:00.000Z",
};

const record: StepRecord = {
  action,
  index: 0,
  decision: { verdict: "allow", reason: "covered-by-grant", grantId: null },
  outcome: { _tag: "Succeeded", verification: "passed" },
  postcondition: { _tag: "ElementState", locator: "#ok", state: "visible" },
  undo: { _tag: "Url", tabId: "tab-1" as never, url: "https://fixture.test/form" },
  network: [{ method: "POST", pathTemplate: "/fixtures", status: 201 }],
  beforeThumbnail: "before.png",
  afterThumbnail: "after.png",
  speed: "careful",
  startedAt: "2026-11-17T12:00:00.000Z",
  finishedAt: "2026-11-17T12:00:00.100Z",
};

const controls: string[] = [];
const pipeline = {
  pause: (key: string) => Effect.sync(() => controls.push(`pause:${key}`)),
  resume: (key: string) => Effect.sync(() => controls.push(`resume:${key}`)),
  next: (key: string) => Effect.sync(() => controls.push(`next:${key}`)),
  skip: (key: string) => Effect.sync(() => controls.push(`skip:${key}`)),
  run: () => Effect.die("This control fixture does not execute actions."),
  undo: () => Effect.die("This control fixture does not undo actions."),
  stopAll: Effect.die("This control fixture has no global stop."),
  setSpeed: () => Effect.void,
  speedFor: () => "careful",
  veto: () => Effect.void,
  setBreakpoints: () => Effect.void,
  events: Stream.empty,
} satisfies ActionPipelineService;

const dependencies = Layer.mergeAll(
  storeLayer,
  Layer.succeed(ActionPipeline, ActionPipeline.of(pipeline)),
  approvalLedgerLayer,
  Layer.effect(MissionRunRegistry, makeRunRegistry),
);
const serviceLayer = Layer.provideMerge(runServiceLayer, dependencies).pipe(
  Layer.provideMerge(NodeFileSystem.layer),
  Layer.provideMerge(NodePath.layer),
);

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.scoped(effect.pipe(Effect.provide(serviceLayer)));

describe("persistent runs", () => {
  it.effect("publishes real steps, receipts and checkpoints to mission control", () =>
    Effect.gen(function* () {
      const result = yield* run(
        Effect.gen(function* () {
          const runs = yield* RunService;
          yield* runs.start(summaryInput);
          yield* runs.appendStep(runId, record);
          const checkpoint = yield* runs.checkpoint(runId);
          const receipt = yield* runs.finish(runId, "finished");
          const registry = yield* MissionRunRegistry;
          const source = yield* registry.read(yield* Clock.currentTimeMillis);
          return { checkpoint, receipt, source, position: yield* runs.scrub(runId, 1) };
        }),
      );
      expect(result.checkpoint?.planCursor).toBe(1);
      expect(result.receipt).toMatchObject({
        verification: { passed: 1, failed: 0, unchecked: 0 },
        canMakeReplay: true,
        canMakeSop: true,
      });
      expect(result.receipt?.writes[0]?.undoable).toBe(true);
      expect(result.receipt?.usage[0]).toMatchObject({
        cachedInputTokens: 750,
        ceilingHitRate: 0.75,
      });
      expect(result.source.runs[0]).toMatchObject({ runId, state: "finished", costUsd: 0 });
      expect(result.source.steps[0]).toMatchObject({
        index: 0,
        status: "done",
        afterThumbnail: "after.png",
      });
      expect(result.position).toMatchObject({ stepNumber: 1, screenshotPath: "after.png" });
    }),
  );

  it.effect("persists replay self-healing and takeover corrections", () =>
    Effect.gen(function* () {
      const result = yield* run(
        Effect.gen(function* () {
          const runs = yield* RunService;
          yield* runs.start(summaryInput);
          yield* runs.appendStep(runId, record);
          yield* runs.finish(runId, "finished");
          const script = yield* runs.makeReplay(runId);
          if (!script) throw new Error("missing replay");
          const outcome = yield* runs.replay(
            script.id,
            { customer_id: "42" },
            {
              execute: async (_step, locator) => locator?._tag === "RoleName",
            },
          );
          yield* runs.editManual({
            origin: "https://fixture.test",
            section: "Gotchas",
            op: "append",
            text: "Use Save draft before Publish.",
            sourceRunId: runId,
            fromTakeover: true,
          });
          const manual = yield* runs.manual("https://fixture.test");
          const found = yield* runs.findReplay("https://fixture.test", "create the fixture", {
            customer_id: "42",
          });
          return { outcome, manual, found };
        }),
      );
      expect(result.outcome).toMatchObject({
        passed: true,
        modelCalls: 0,
        divergedAt: 0,
        healedAt: 0,
      });
      expect(result.outcome.script.version).toBe(2);
      expect(result.manual.edits.map((edit) => edit.fromTakeover)).toEqual([false, true]);
      expect(result.found?.script.version).toBe(2);
    }),
  );

  it.effect("records a blocked workflow draft while Keystone Cloud proxy awaits Stage 1B", () =>
    run(
      Effect.gen(function* () {
        const blockedRunId = "run-sop-blocked" as AgentRunId;
        const runs = yield* RunService;
        yield* runs.start({ ...summaryInput, runId: blockedRunId });
        yield* runs.appendStep(blockedRunId, {
          ...record,
          action: {
            ...action,
            runId: blockedRunId,
            stepId: "step-sop-blocked" as AgentAction["stepId"],
          },
        });
        yield* runs.finish(blockedRunId, "finished");
        const denial = yield* runs.draftSop(blockedRunId).pipe(Effect.result);
        expect(denial._tag).toBe("Failure");
        if (denial._tag === "Failure") {
          expect(denial.failure.code).toBe("browser_unavailable");
          expect(denial.failure.message).toContain("Stage 1B");
        }
        const stored = yield* (yield* RunStore).sopDraft(blockedRunId);
        expect(stored).toMatchObject({
          status: "blocked",
          tool: "keystone_draft_workflow",
          errorCode: "keystone-stage1a-removed",
          input: { title: "Create the fixture" },
        });
      }),
    ),
  );

  it.effect("refuses a foreign undo before entering the action pipeline", () =>
    run(
      Effect.gen(function* () {
        const runs = yield* RunService;
        yield* runs.start({
          ...summaryInput,
          agent: "thread:thread-fixture" as RunSummary["agent"],
          threadId: ThreadId.make("thread-fixture"),
        });
        yield* runs.appendStep(runId, record);
        const foreign: AgentCaller = {
          principal: {
            _tag: "Thread",
            threadId: ThreadId.make("thread-other"),
            environmentId: summaryInput.environmentId,
            providerInstanceId: null,
          },
          display: { label: "Foreign fixture", providerKind: null, environmentInitial: "F" },
          environmentId: summaryInput.environmentId,
          readOnly: false,
        };
        const denial = yield* runs
          .undo(foreign, action.stepId, {
            action: () => action,
            execute: () => Effect.void,
          })
          .pipe(Effect.flip);
        expect(denial.code).toBe("no_grant");
      }),
    ),
  );

  it.effect("connects mission debugger controls to ActionPipeline", () =>
    Effect.gen(function* () {
      yield* run(
        Effect.gen(function* () {
          const runs = yield* RunService;
          yield* runs.start(summaryInput);
          expect(yield* runs.control(runId, "pause")).toBe(true);
          expect(yield* runs.control(runId, "resume")).toBe(true);
          expect(yield* runs.control(runId, "step")).toBe(true);
          expect(yield* runs.control(runId, "skip")).toBe(true);
        }),
      );
      expect(controls).toEqual([
        "pause:run-fixture",
        "resume:run-fixture",
        "next:run-fixture",
        "skip:run-fixture",
      ]);
    }),
  );
});
