import { expect, it } from "@effect/vitest";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type AgentRunId,
  type RunSummary,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { ActionPipeline, type ActionPipelineService } from "../actions/ActionPipeline.ts";
import { layerMemory as approvalLedgerLayer } from "../actions/ApprovalLedger.ts";
import { AgentControl, type AgentCaller } from "../browser/agents/AgentControl.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { makeRunRegistry, MissionRunRegistry } from "../mission/MissionRunRegistry.ts";
import { layerTools } from "./handlers.ts";
import { layer as runServiceLayer } from "./RunService.ts";
import { openForTest as storeLayer, RunStore } from "./RunStore.ts";
import { RunsToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("env-runs-tools");
const ownerId = ThreadId.make("thread-owner");
const otherId = ThreadId.make("thread-other");
const readOnlyId = ThreadId.make("thread-readonly");
const runId = "run-tools" as AgentRunId;
const summary: RunSummary = {
  runId,
  parentRunId: null,
  title: "Authorized fixture",
  agent: "thread:thread-owner" as RunSummary["agent"],
  personaId: null,
  machine: "pc",
  environmentId,
  threadId: ownerId,
  state: "working",
  resumesAt: null,
  declaredOrigins: ["https://fixture.test"],
  plan: [],
  stepCount: 0,
  preludeHash: null,
  preludeChanged: false,
  usage: [],
  startedAt: "2026-11-17T12:00:00.000Z",
  finishedAt: null,
};

const scope = (threadId: ThreadId): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId,
  capabilities: new Set(["preview"]),
  issuedAt: 0,
  requestNamespace: "runs-handler-test",
  client: undefined,
  thread: {
    threadId,
    providerInstanceId: ProviderInstanceId.make("pi"),
    providerSessionId: "runs-handler-test",
  },
});

const threadCaller = Effect.fn("RunsTest.threadCaller")(function* (
  identity: { readonly threadId: ThreadId; readonly providerInstanceId: ProviderInstanceId | null },
  environment: EnvironmentId,
): Effect.fn.Return<AgentCaller> {
  yield* Effect.void;
  return {
    principal: {
      _tag: "Thread",
      threadId: identity.threadId,
      environmentId: environment,
      providerInstanceId: identity.providerInstanceId,
    },
    display: { label: identity.threadId, providerKind: null, environmentInitial: "F" },
    environmentId: environment,
    readOnly: identity.threadId === readOnlyId,
  };
});

const pipeline = ActionPipeline.of({
  pause: (key) => Effect.sync(() => controlCalls.push(`pause:${key}`)),
  resume: () => Effect.void,
  next: () => Effect.void,
  skip: () => Effect.void,
  run: () => Effect.die("This authorization fixture does not execute actions."),
  undo: () => Effect.die("This authorization fixture does not undo actions."),
  stopAll: Effect.die("This authorization fixture has no global stop."),
  setSpeed: () => Effect.void,
  speedFor: () => "careful",
  veto: () => Effect.void,
  setBreakpoints: () => Effect.void,
  events: Stream.empty,
} satisfies ActionPipelineService);

const controlCalls: string[] = [];
const dependencies = Layer.mergeAll(
  storeLayer,
  Layer.succeed(ActionPipeline, pipeline),
  approvalLedgerLayer,
  Layer.effect(MissionRunRegistry, makeRunRegistry),
  Layer.mock(PreviewAutomationBroker)({}),
  Layer.mock(AgentControl)({ threadCaller, auditRefusal: () => Effect.void }),
  Layer.mock(AgentIdentities)({}),
);
const toolkitLayer = Layer.provideMerge(
  McpToolAccess.HandlersLayer.layer(layerTools),
  Layer.mergeAll(dependencies, runServiceLayer.pipe(Layer.provideMerge(dependencies))),
).pipe(Layer.provideMerge(NodeFileSystem.layer), Layer.provideMerge(NodePath.layer));

const failureCode = (outcome: Exit.Exit<unknown, unknown>): unknown => {
  if (Exit.isSuccess(outcome)) return null;
  const failure = Cause.findErrorOption(outcome.cause);
  return Option.isSome(failure) &&
    failure.value &&
    typeof failure.value === "object" &&
    "code" in failure.value
    ? failure.value.code
    : null;
};

const call = (
  name: "plan_set" | "run_control" | "manual_edit",
  params: Schema.Json,
  threadId: ThreadId,
) =>
  Effect.gen(function* () {
    const toolkit = yield* RunsToolkit;
    return yield* toolkit
      .handle(name, params)
      .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.exit);
  }).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope(threadId)));

it.effect("checks run ownership and read-only access on mutating tools", () =>
  Effect.gen(function* () {
    const store = yield* RunStore;
    yield* store.putRun(summary);
    const plan = {
      runId,
      steps: [{ title: "Write", target: { _tag: "None" }, postcondition: null }],
    };
    const foreign = yield* call("plan_set", plan, otherId);
    const readOnlyPlan = yield* call("plan_set", plan, readOnlyId);
    const readOnlyControl = yield* call("run_control", { runId, control: "pause" }, readOnlyId);
    expect(failureCode(foreign)).toBe("no_grant");
    expect(failureCode(readOnlyPlan)).toBe("read_only_lease");
    expect(failureCode(readOnlyControl)).toBe("read_only_lease");
    const readOnlyEdit = yield* call(
      "manual_edit",
      {
        origin: "https://fixture.test",
        section: "Gotchas",
        op: "append",
        text: "Read-only write attempt",
        sourceRunId: runId,
        fromTakeover: false,
      },
      readOnlyId,
    );
    expect(failureCode(readOnlyEdit)).toBe("read_only_lease");
    const allowed = yield* call("run_control", { runId, control: "pause" }, ownerId);
    expect(Exit.isSuccess(allowed)).toBe(true);
    expect(controlCalls).toEqual([`pause:${runId}`]);
  }).pipe(Effect.provide(toolkitLayer)),
);
