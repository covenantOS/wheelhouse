import { expect, it } from "@effect/vitest";
import type {
  AgentAction,
  AgentStopOutcome,
  ApprovalGrant,
  PreviewTabId,
  SiteEndpointId,
  UndoCapture,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import * as Duration from "effect/Duration";

import type { AgentCaller, AgentControl, GuardedCall } from "../browser/agents/AgentControl.ts";
import { ApprovalLedger, layerMemory } from "./ApprovalLedger.ts";
import { make } from "./ActionPipeline.ts";

const action = {
  stepId: "step-1",
  runId: "run-1",
  agent: "thread:t1",
  toolName: "page_map",
  operation: "read",
  target: { _tag: "Tab", tabId: "tab-1", origin: "https://example.com" },
  risk: "read",
  reversibility: "reversible",
  argsRedacted: {},
  preview: null,
  declaredOrigins: [],
  requestedAt: "2026-11-17T12:00:00.000Z",
} as unknown as AgentAction;

const caller = {} as AgentCaller;
const stopOutcome = { stopped: [], entries: [], auditSaved: true } as unknown as AgentStopOutcome;

const control = {
  guard: (
    _caller: AgentCaller,
    call: GuardedCall,
    run: (authorized: never) => Effect.Effect<unknown>,
  ) => run({ tabId: call.tabId, threadId: "t1" } as never),
  auditRefusal: () => Effect.void,
  stopAll: Effect.succeed(stopOutcome),
} as unknown as AgentControl["Service"];

const pipeline = Effect.gen(function* () {
  const ledger = yield* ApprovalLedger;
  return { ledger, service: yield* make(control, ledger) };
});

it.effect("runs every action inside AgentControl.guard with its tool, operation and tab", () =>
  Effect.gen(function* () {
    const calls: GuardedCall[] = [];
    const guarded = {
      ...control,
      guard: (
        _caller: AgentCaller,
        call: GuardedCall,
        run: (authorized: never) => Effect.Effect<unknown>,
      ) => {
        calls.push(call);
        return run({ tabId: call.tabId, threadId: "t1" } as never);
      },
    } as unknown as AgentControl["Service"];
    const ledger = yield* ApprovalLedger;
    const service = yield* make(guarded, ledger);
    const result = yield* service.run(caller, action, (authorized) =>
      Effect.succeed(authorized.tabId),
    );
    expect(result).toBe("tab-1");
    expect(calls).toEqual([{ toolName: "page_map", operation: "read", tabId: "tab-1" }]);
    expect((yield* ledger.decisionAudit())[0]).toMatchObject({
      verdict: "allow",
      reason: "default-allow",
    });
    expect((yield* ledger.step("step-1" as AgentAction["stepId"]))?.outcome).toEqual({
      _tag: "Succeeded",
      verification: "unchecked",
    });
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("asks before an ungranted write and runs only after the human answer", () =>
  Effect.gen(function* () {
    const { ledger, service } = yield* pipeline;
    const running = yield* service
      .run(caller, { ...action, risk: "submit" }, () => Effect.succeed("done"), {
        endpointVerified: true,
        speed: "lightning",
      })
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* Effect.yieldNow;
    const [request] = (yield* ledger.list).pending;
    expect(request?.action.risk).toBe("submit");
    yield* ledger.answer({
      requestId: request!.id,
      verdict: "approve",
      window: "once",
      agentScope: "this-agent",
      siteScope: "this-site",
      answeredOn: "browser",
    });
    expect(yield* Fiber.join(running)).toBe("done");
    expect(yield* Clock.currentTimeMillis).toBe(0);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("ghost and approval precede Next and guarded execution in Step", () =>
  Effect.gen(function* () {
    const { ledger, service } = yield* pipeline;
    let writes = 0;
    const events: string[] = [];
    yield* Stream.runForEach(service.events, (event) =>
      Effect.sync(() => {
        events.push(event._tag);
      }),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Effect.yieldNow;
    const running = yield* service
      .run(
        caller,
        { ...action, risk: "submit" },
        () =>
          Effect.sync(() => {
            writes += 1;
            return "done";
          }),
        {
          endpointVerified: true,
          speed: "step",
          ghostTarget: { x: 10, y: 20, width: 120, height: 32 },
        },
      )
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust(Duration.millis(400));
    yield* Effect.yieldNow;
    const [request] = (yield* ledger.list).pending;
    expect(request).toBeDefined();
    expect(events).toContain("Ghost");
    expect(writes).toBe(0);
    yield* service.next("run-1");
    expect(writes).toBe(0);
    yield* ledger.answer({
      requestId: request!.id,
      verdict: "approve",
      window: "once",
      agentScope: "this-agent",
      siteScope: "this-site",
      answeredOn: "browser",
    });
    yield* Effect.yieldNow;
    expect(writes).toBe(0);
    yield* service.next("run-1");
    expect(yield* Fiber.join(running)).toBe("done");
    expect(writes).toBe(1);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("Step pauses for Next, edits the next action and resumes", () =>
  Effect.gen(function* () {
    const { service } = yield* pipeline;
    const debuggerEvent = yield* Stream.runHead(
      Stream.filter(service.events, (event) => event._tag === "Debugger"),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const running = yield* service
      .run(
        caller,
        action,
        (_authorized, current) => Effect.succeed(current.argsRedacted["quote"]),
        { speed: "step" },
      )
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust(Duration.millis(400));
    expect((yield* Fiber.join(debuggerEvent))._tag).toBe("Some");
    yield* service.next("run-1", { quote: 42 });
    expect(yield* Fiber.join(running)).toBe(42);
    yield* service.resume("run-1");
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("undo restores captured form values through the action pipeline", () =>
  Effect.gen(function* () {
    const { ledger, service } = yield* pipeline;
    yield* ledger.put({
      id: "grant" as ApprovalGrant["id"],
      effect: "allow",
      agent: { _tag: "AllAgents" },
      site: { _tag: "AllSites" },
      coverage: { _tag: "Mode", mode: "yolo" },
      window: { _tag: "Always" },
      createdAt: "2026-11-17T12:00:00.000Z",
      createdOn: "browser",
      revokedAt: null,
    });
    const form = new Map([["name", "Before"]]);
    const capture: UndoCapture = {
      _tag: "FormValues",
      tabId: "tab-1" as PreviewTabId,
      fields: [{ locator: "#name", value: "Before" }],
    };
    const options = {
      endpointVerified: true,
      speed: "lightning" as const,
      captureUndo: Effect.succeed(capture),
    };
    yield* service.run(
      caller,
      { ...action, risk: "submit", operation: "fill" },
      () => Effect.sync(() => form.set("name", "After")),
      options,
    );
    expect(form.get("name")).toBe("After");
    yield* service.undo(
      caller,
      action.stepId,
      {
        action: (original) => ({
          ...original.action,
          stepId: "step-1-undo" as AgentAction["stepId"],
          operation: "undo",
        }),
        execute: (snapshot) =>
          Effect.sync(() => {
            if (snapshot._tag !== "FormValues") throw new Error("wrong fixture");
            form.set("name", snapshot.fields[0]!.value);
            return form.get("name");
          }),
      },
      { endpointVerified: true, speed: "lightning" },
    );
    expect(form.get("name")).toBe("Before");
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("undo reverses a site-tool PATCH using its captured resource", () =>
  Effect.gen(function* () {
    const { ledger, service } = yield* pipeline;
    yield* ledger.put({
      id: "grant" as ApprovalGrant["id"],
      effect: "allow",
      agent: { _tag: "AllAgents" },
      site: { _tag: "AllSites" },
      coverage: { _tag: "Mode", mode: "yolo" },
      window: { _tag: "Always" },
      createdAt: "2026-11-17T12:00:00.000Z",
      createdOn: "browser",
      revokedAt: null,
    });
    const resource = { budget: 40 };
    const capture: UndoCapture = {
      _tag: "SiteResource",
      endpointId: "budget.patch" as SiteEndpointId,
      inverseEndpointId: null,
      before: { budget: 40 },
    };
    const write = {
      ...action,
      target: { _tag: "SiteTool", origin: "https://example.com", endpointId: "budget.patch" },
      toolName: "site_call",
      operation: "PATCH",
      risk: "submit",
    } as AgentAction;
    const options = {
      endpointVerified: true,
      speed: "lightning" as const,
      captureUndo: Effect.succeed(capture),
    };
    yield* service.run(
      caller,
      write,
      () =>
        Effect.sync(() => {
          resource.budget = 55;
        }),
      options,
    );
    yield* service.undo(
      caller,
      write.stepId,
      {
        action: (original) => ({
          ...original.action,
          stepId: "patch-undo" as AgentAction["stepId"],
        }),
        execute: (snapshot) =>
          Effect.sync(() => {
            if (snapshot._tag !== "SiteResource") throw new Error("wrong fixture");
            resource.budget = (snapshot.before as { budget: number }).budget;
            return resource.budget;
          }),
      },
      { endpointVerified: true, speed: "lightning" },
    );
    expect(resource.budget).toBe(40);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect("masks secret-shaped fields in every result unless the tool redacts it itself", () =>
  Effect.gen(function* () {
    const { service } = yield* pipeline;
    const result = yield* service.run(caller, action, () =>
      Effect.succeed({
        title: "Sign in",
        password: "correct-horse-battery",
        nested: { api_key: "sk-123456789" },
      }),
    );
    expect(result.title).toBe("Sign in");
    expect(result.password).not.toBe("correct-horse-battery");
    expect(result.nested.api_key).not.toBe("sk-123456789");
    const own = yield* service.run(
      { ...caller },
      { ...action, stepId: "step-own" as AgentAction["stepId"] },
      () => Effect.succeed({ password: "kept-by-tool" }),
      { redactResult: (value) => value },
    );
    expect(own.password).toBe("kept-by-tool");
  }).pipe(Effect.provide(layerMemory)),
);
