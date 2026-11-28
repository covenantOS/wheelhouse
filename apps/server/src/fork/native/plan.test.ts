import type { AgentAction, NativeWindowRef, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { ActionPipeline } from "../actions/ActionPipeline.ts";
import type { AgentCaller } from "../browser/agents/AgentControl.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { NativeHost, layer as hostLayer } from "./NativeHost.ts";
import { CrossAppPlans, layer as plansLayer, type PlanPorts } from "./plan.ts";
import type { CrossAppPlan, CrossAppStep } from "./planSchema.ts";

const caller = {
  principal: { _tag: "Thread", threadId: "t1" as ThreadId },
} as unknown as AgentCaller;
const WIN = "win:99:qb" as NativeWindowRef;

const ledger: AgentAction[] = [];
let refuseRisk: string | null = null;

const run = <A, E, R>(
  _caller: AgentCaller,
  action: AgentAction,
  execute: (authorized: never, action: AgentAction) => Effect.Effect<A, E, R>,
  options?: { readonly verify?: (result: A) => Effect.Effect<unknown, E, R> },
) =>
  Effect.gen(function* () {
    ledger.push(action);
    if (refuseRisk === action.risk)
      return yield* browserToolFailure("invalid_request", "The action was not approved.");
    const result = yield* execute({} as never, action);
    if (options?.verify !== undefined) yield* options.verify(result);
    return result;
  });

const pipeline = Layer.succeed(ActionPipeline, { run } as unknown as ActionPipeline["Service"]);

const testLayer = plansLayer.pipe(
  Layer.provideMerge(Layer.mergeAll(hostLayer, pipeline, NodeFileSystem.layer)),
);

const snapshot = {
  window: {
    ref: WIN,
    app: "QuickBooks",
    title: "Enter Bills",
    pid: 99,
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    elevated: false,
  },
  nodes: [
    {
      ref: "n1",
      parentRef: null,
      role: "edit",
      name: "Amount",
      value: null,
      states: [],
      bounds: null,
    },
    {
      ref: "n2",
      parentRef: null,
      role: "button",
      name: "Save & Close",
      value: null,
      states: [],
      bounds: null,
    },
  ],
  truncated: false,
  generation: 4,
};

const answer = (host: NativeHost["Service"], result: unknown) =>
  Effect.gen(function* () {
    const command = yield* host.take(30_000);
    if (command === null) return null;
    yield* host.settle({ id: command.id, ok: true, result });
    return command.payload;
  });

const target = { _tag: "NativeWindow", window: WIN, app: "QuickBooks" } as const;
const step = (
  partial: Partial<CrossAppStep> & Pick<CrossAppStep, "id" | "operation">,
): CrossAppStep => ({
  title: partial.id,
  target,
  args: {},
  ...partial,
});

const plan = (steps: ReadonlyArray<CrossAppStep>, dryRun: boolean): CrossAppPlan => ({
  title: "Invoice to QuickBooks",
  dryRun,
  steps,
});

const ready = Effect.gen(function* () {
  ledger.length = 0;
  refuseRisk = null;
  const host = yield* NativeHost;
  yield* host.report({ kind: "hello", host: "PC", platform: "win32" });
  return host;
});

it.effect("runs a native step, classifies it from the control's name and verifies the value", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    const plans = yield* CrossAppPlans;
    const worker = yield* Effect.forkDetach(
      Effect.gen(function* () {
        yield* answer(host, snapshot);
        yield* answer(host, { _tag: "Done", value: "120.00" });
        yield* answer(host, { _tag: "Done", value: "120.00" });
      }),
    );
    const report = yield* plans.run(
      caller,
      plan(
        [
          step({ id: "s1", operation: "snapshot" }),
          step({
            id: "s2",
            operation: "act.setValue",
            args: { ref: "n1", value: "120.00" },
            postcondition: { _tag: "NativeValue", window: WIN, ref: "n1", equals: "120.00" },
          }),
        ],
        false,
      ),
    );
    yield* Fiber.join(worker);
    expect(report.stoppedAt).toBeNull();
    expect(report.steps.map((s) => [s.outcome, s.risk, s.verification])).toEqual([
      ["done", "read", "unchecked"],
      ["done", "input", "passed"],
    ]);
    expect(ledger.map((a) => a.operation)).toEqual(["snapshot", "act.setValue"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("shows and sends the same normalized payment terms through plan approval", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    const plans = yield* CrossAppPlans;
    yield* host.noteSnapshot(
      WIN,
      4,
      [
        {
          ref: "n0",
          parentRef: null,
          role: "dialog",
          name: "Payment",
          value: null,
          bounds: null,
        },
        {
          ref: "n1",
          parentRef: "n0",
          role: "text",
          name: "Order total: $049.00",
          value: null,
          bounds: null,
        },
        {
          ref: "n2",
          parentRef: "n0",
          role: "text",
          name: "Pay to: Acme Supply",
          value: null,
          bounds: null,
        },
        {
          ref: "n3",
          parentRef: "n0",
          role: "text",
          name: "Order #PO-1042",
          value: null,
          bounds: null,
        },
        {
          ref: "n4",
          parentRef: "n0",
          role: "button",
          name: "Place order",
          value: null,
          bounds: null,
        },
      ],
      {
        app: "Checkout.exe",
        title: "Secure checkout",
        textByRef: {
          n0: "Payment\nOrder total: $049.00\nPay to: Acme Supply\nOrder #PO-1042\nPlace order",
        },
      },
    );
    const worker = yield* Effect.forkDetach(answer(host, { _tag: "Done", value: null }));
    yield* plans.run(
      caller,
      plan([step({ id: "buy", operation: "act.press", args: { ref: "n4" } })], false),
    );
    const payload = yield* Fiber.join(worker);
    const terms = {
      hash: expect.stringMatching(/^fnv1a64:[0-9a-f]{16}$/),
      amounts: ["order total=ambiguous($) 49"],
      payee: "acme supply",
      orderId: "PO-1042",
      locale: "en-US",
      raw: "Payment\nOrder total: $049.00\nPay to: Acme Supply\nOrder #PO-1042\nPlace order",
    };
    expect(ledger[0]?.argsRedacted).toMatchObject({ transaction: terms });
    expect(payload).toMatchObject({ moneyApproval: { terms } });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a dry run fills the form but records the Save step without running it", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    const plans = yield* CrossAppPlans;
    yield* host.noteSnapshot(WIN, 4, [
      { ref: "n1", role: "edit", name: "Amount", value: null, bounds: null },
      { ref: "n2", role: "button", name: "Save & Close", value: null, bounds: null },
    ]);
    const worker = yield* Effect.forkDetach(answer(host, { _tag: "Done", value: "120.00" }));
    const report = yield* plans.run(
      caller,
      plan(
        [
          step({ id: "fill", operation: "act.setValue", args: { ref: "n1", value: "120.00" } }),
          step({ id: "save", operation: "act.press", args: { ref: "n2" } }),
        ],
        true,
      ),
    );
    yield* Fiber.join(worker);
    expect(report.steps.map((s) => [s.stepId, s.outcome, s.risk])).toEqual([
      ["fill", "done", "input"],
      ["save", "dry-run", "submit"],
    ]);
    expect(ledger.map((a) => a.stepId)).toHaveLength(1);
    expect(yield* host.take(0)).toBeNull();
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a declared risk can only raise the class, never lower it", () =>
  Effect.gen(function* () {
    yield* ready;
    const plans = yield* CrossAppPlans;
    const ports: PlanPorts = { keystone: () => Effect.succeed({ sent: true }) };
    const report = yield* plans.run(
      caller,
      plan(
        [
          step({
            id: "mail",
            target: { _tag: "Keystone", tool: "gmail_send", client: null },
            operation: "keystone.gmail_send",
            risk: "read",
          }),
          step({
            id: "time",
            target: { _tag: "Keystone", tool: "flow_log_time", client: null },
            operation: "keystone.flow_log_time",
          }),
          step({
            id: "read",
            target: { _tag: "Keystone", tool: "gmail_read", client: null },
            operation: "keystone.gmail_read",
          }),
        ],
        true,
      ),
      ports,
    );
    expect(report.steps.map((s) => [s.stepId, s.risk, s.outcome])).toEqual([
      ["mail", "people", "dry-run"],
      ["time", "submit", "dry-run"],
      ["read", "read", "done"],
    ]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("stops at the first failed postcondition and runs nothing after it", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    const plans = yield* CrossAppPlans;
    yield* host.noteSnapshot(WIN, 4, [
      { ref: "n1", role: "edit", name: "Amount", value: null, bounds: null },
    ]);
    const worker = yield* Effect.forkDetach(
      Effect.gen(function* () {
        yield* answer(host, { _tag: "Done", value: "99" });
        yield* answer(host, { _tag: "Done", value: "99" });
      }),
    );
    const report = yield* plans.run(
      caller,
      plan(
        [
          step({
            id: "amount",
            operation: "act.setValue",
            args: { ref: "n1", value: "120.00" },
            postcondition: { _tag: "NativeValue", window: WIN, ref: "n1", equals: "120.00" },
          }),
          step({ id: "after", operation: "snapshot" }),
        ],
        false,
      ),
    );
    yield* Fiber.join(worker);
    expect(report.stoppedAt).toBe("amount");
    expect(report.steps.map((s) => [s.stepId, s.verification])).toEqual([["amount", "failed"]]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("reports a refused step, stops, and keeps an optional one from stopping the plan", () =>
  Effect.gen(function* () {
    yield* ready;
    const plans = yield* CrossAppPlans;
    refuseRisk = "submit";
    const ports: PlanPorts = { keystone: () => Effect.succeed({ ok: true }) };
    const keystone = (id: string, optional: boolean) =>
      step({
        id,
        target: { _tag: "Keystone", tool: "flow_log_time", client: null },
        operation: "keystone.flow_log_time",
        optional,
      });
    const report = yield* plans.run(
      caller,
      plan([keystone("a", true), keystone("b", false), keystone("c", false)], false),
      ports,
    );
    expect(report.steps.map((s) => [s.stepId, s.outcome])).toEqual([
      ["a", "refused"],
      ["b", "refused"],
    ]);
    expect(report.stoppedAt).toBe("b");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("files: reads, checks existence, and verifies a saved file's size", () =>
  Effect.gen(function* () {
    yield* ready;
    const plans = yield* CrossAppPlans;
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const path = `${dir}/invoice.txt`;
    yield* fs.writeFileString(path, "Bill 120.00");
    const file = { _tag: "File", path } as const;
    const report = yield* plans.run(
      caller,
      plan(
        [
          step({ id: "stat", target: file, operation: "file.stat" }),
          step({
            id: "read",
            target: file,
            operation: "file.read",
            postcondition: { _tag: "FileExists", path, minBytes: 5 },
          }),
          step({
            id: "big",
            target: file,
            operation: "file.stat",
            postcondition: { _tag: "FileExists", path, minBytes: 5_000 },
          }),
        ],
        false,
      ),
    );
    expect(report.steps.map((s) => [s.stepId, s.outcome, s.verification])).toEqual([
      ["stat", "done", "unchecked"],
      ["read", "done", "passed"],
      ["big", "done", "failed"],
    ]);
    expect(report.stoppedAt).toBe("big");
    expect(report.steps[1]?.output).toEqual({ text: "Bill 120.00" });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("a Keystone or tab step without a wired runner fails honestly", () =>
  Effect.gen(function* () {
    yield* ready;
    const plans = yield* CrossAppPlans;
    const report = yield* plans.run(
      caller,
      plan(
        [
          step({
            id: "mail",
            target: { _tag: "Keystone", tool: "gmail_read", client: null },
            operation: "keystone.gmail_read",
          }),
        ],
        false,
      ),
    );
    expect(report.steps[0]).toMatchObject({
      outcome: "failed",
      error: expect.stringContaining("wired"),
    });
  }).pipe(Effect.provide(testLayer)),
);
