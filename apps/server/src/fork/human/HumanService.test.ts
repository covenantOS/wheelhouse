import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import type { HumanAnswer, HumanAskKind } from "@t3tools/contracts";

import * as ServerConfig from "../../config.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import * as HumanServiceModule from "./HumanService.ts";

const { HumanService } = HumanServiceModule;

const stoppedThreads: string[] = [];
const stoppedLeases: string[] = [];
let stoppedAll = 0;

const agentControlStub = Layer.mock(AgentControl)({
  stopAll: Effect.sync(() => {
    stoppedAll += 1;
    return { complete: true, unsettled: [] };
  }),
  stopLease: (leaseId: string) =>
    Effect.sync(() => {
      stoppedLeases.push(leaseId);
      return { complete: true, unsettled: [] };
    }),
  stopThread: (threadId: string) =>
    Effect.sync(() => {
      stoppedThreads.push(threadId);
      return { complete: true, unsettled: [] };
    }),
});

const testLayer = HumanServiceModule.layer.pipe(
  Layer.provideMerge(agentControlStub),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-slp-human-" })),
  Layer.provideMerge(NodeServices.layer),
);

const confirmKind: HumanAskKind = { _tag: "Confirm" };

/**
 * Waits for the ask to reach the inbox. The ask runs in its own fiber, so the test waits for the
 * write instead of guessing how many scheduler turns the write takes.
 */
const waitForAsks = (human: HumanServiceModule.HumanServiceShape, count: number) =>
  Effect.gen(function* () {
    // oxlint-disable-next-line t3code/no-polling-loop-in-tests -- The ask runs in a forked fiber and publishes no signal the test can await before the write lands.
    for (let attempt = 0; attempt < 1_000; attempt += 1) {
      const asks = yield* human.pending();
      if (asks.length >= count) return asks;
      yield* Effect.yieldNow;
    }
    return yield* human.pending();
  });

it.effect("an answer settles the ask", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    const fiber = yield* Effect.forkChild(
      human.ask({
        question: "Send the Kincaid invoice?",
        kind: confirmKind,
        default: false,
        timeoutMs: 60_000,
        urgency: "normal",
        agent: "thread:t1" as never,
        runId: "run-1" as never,
        threadId: "thread-1",
      }),
    );
    const pending = yield* waitForAsks(human, 1);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.ask.question).toBe("Send the Kincaid invoice?");
    expect(pending[0]?.threadId).toBe("thread-1");

    const answer: HumanAnswer = {
      askId: pending[0]!.ask.id,
      answeredOn: "browser",
      value: true,
      batch: null,
      remember: "none",
      answeredAt: "2026-01-01T00:00:00.000Z" as never,
      undoableUntil: null,
    };
    yield* human.answer(answer);
    const result = yield* Fiber.join(fiber);
    expect(result.value).toBe(true);
    expect(result.answeredOn).toBe("browser");
    expect(yield* human.pending()).toHaveLength(0);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("the timeout answers with the default so nothing blocks", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    const fiber = yield* Effect.forkChild(
      human.ask({
        question: "Which account?",
        kind: confirmKind,
        default: false,
        timeoutMs: 1_000,
        urgency: "normal",
        agent: "thread:t1" as never,
      }),
    );
    yield* waitForAsks(human, 1);
    yield* TestClock.adjust("2 seconds");
    const result = yield* Fiber.join(fiber);
    expect(result.answeredOn).toBe("timeout");
    expect(result.value).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("an ask without a timeout is refused", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    const failure = yield* human
      .ask({
        question: "Anything?",
        kind: confirmKind,
        timeoutMs: 0,
        urgency: "normal",
        agent: "thread:t1" as never,
      })
      .pipe(Effect.flip);
    expect(String(failure)).toContain("timeout");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("forty rows come back in one answer", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    const rows = Array.from({ length: 40 }, (_, index) => ({
      id: `row-${index}`,
      title: `Reply to client ${index}`,
      preview: "Thanks for the update.",
      risk: "people" as const,
    }));
    const fiber = yield* Effect.forkChild(
      human.ask({
        question: "Send these 40 replies?",
        kind: { _tag: "ApproveBatch", rows },
        default: "skip",
        timeoutMs: 60_000,
        urgency: "normal",
        agent: "thread:t1" as never,
      }),
    );
    const pending = yield* waitForAsks(human, 1);
    expect(pending).toHaveLength(1);
    yield* human.answer({
      askId: pending[0]!.ask.id,
      answeredOn: "browser",
      value: null,
      batch: rows.map((row) => ({ rowId: row.id, verdict: "approve" as const, edited: null })),
      remember: "none",
      answeredAt: "2026-01-01T00:00:00.000Z" as never,
      undoableUntil: null,
    });
    const result = yield* Fiber.join(fiber);
    expect(result.batch).toHaveLength(40);
    expect(result.batch?.every((verdict) => verdict.verdict === "approve")).toBe(true);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("the ask moves to the phone after 60 seconds", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    yield* human.notePresence("browser");
    const fiber = yield* Effect.forkChild(
      human.ask({
        question: "Which client?",
        kind: confirmKind,
        default: false,
        timeoutMs: 600_000,
        urgency: "normal",
        agent: "thread:t1" as never,
      }),
    );
    yield* waitForAsks(human, 1);
    yield* TestClock.adjust("59 seconds");
    const before = yield* human.pending();
    expect(before[0]?.device).toBe("browser");
    expect(before[0]?.escalated).toBe(false);

    yield* TestClock.adjust("2 seconds");
    const after = yield* human.pending();
    expect(after[0]?.device).toBe("phone");
    expect(after[0]?.escalated).toBe(true);

    yield* human.answer({
      askId: after[0]!.ask.id,
      answeredOn: "phone",
      value: true,
      batch: null,
      remember: "none",
      answeredAt: "2026-01-01T00:00:00.000Z" as never,
      undoableUntil: null,
    });
    yield* Fiber.join(fiber);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("stopping a run from the phone ends it inside 500 ms", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    stoppedThreads.length = 0;
    const fiber = yield* Effect.forkChild(
      human.ask({
        question: "Which client?",
        kind: confirmKind,
        default: false,
        timeoutMs: 600_000,
        urgency: "normal",
        agent: "thread:t1" as never,
        runId: "run-9" as never,
        threadId: "thread-9",
      }),
    );
    yield* waitForAsks(human, 1);
    const startedAt = yield* Clock.currentTimeMillis;
    const outcome = yield* human.stopRun({ runId: "run-9" });
    const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
    expect(outcome.stopped).toBe(1);
    expect(outcome.threads).toBe(1);
    expect(stoppedThreads).toEqual(["thread-9"]);
    expect(elapsed).toBeLessThan(500);
    const result = yield* Fiber.join(fiber);
    expect(result.answeredOn).toBe("timeout");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("stopping one run leaves the other runs' threads alone", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    stoppedThreads.length = 0;
    const ask = (runId: string, threadId: string) =>
      Effect.forkChild(
        human.ask({
          question: "Which client?",
          kind: confirmKind,
          default: false,
          timeoutMs: 600_000,
          urgency: "normal",
          agent: `thread:${threadId}` as never,
          runId: runId as never,
          threadId,
        }),
      );
    const first = yield* ask("run-a", "thread-a");
    const second = yield* ask("run-b", "thread-b");
    yield* waitForAsks(human, 2);
    const outcome = yield* human.stopRun({ runId: "run-a" });
    expect(outcome).toEqual({ stopped: 1, threads: 1 });
    expect(stoppedThreads).toEqual(["thread-a"]);
    expect((yield* human.pending()).map((entry) => entry.runId)).toEqual(["run-b"]);
    yield* Fiber.join(first);
    yield* human.stopRun({ runId: "run-b" });
    yield* Fiber.join(second);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("stop all and stop a lease go through the agent control stop", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    stoppedAll = 0;
    stoppedLeases.length = 0;
    yield* human.stopRun({ leaseId: "lease-3" });
    expect(stoppedLeases).toEqual(["lease-3"]);
    const outcome = yield* human.stopRun({ all: true });
    expect(stoppedAll).toBe(1);
    expect(outcome.stopped).toBe(0);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("an answer remembered for the site comes back without waiting", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    yield* human.remember({
      scope: "site",
      origin: "https://app.towbook.com",
      kind: "Confirm",
      value: true,
    });
    const result = yield* human.ask({
      question: "Keep going?",
      kind: confirmKind,
      default: false,
      timeoutMs: 600_000,
      urgency: "normal",
      agent: "thread:t1" as never,
      origin: "https://app.towbook.com",
      risk: "read",
      allowPreAnswer: true,
    });
    expect(result.answeredOn).toBe("bot-preanswer");
    expect(result.value).toBe(true);
    expect(result.undoableUntil).not.toBeNull();
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a pick ask keeps the candidates the agent sent", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    const fiber = yield* Effect.forkChild(
      human.ask({
        question: "Which tab holds the signed change order?",
        kind: { _tag: "PickTab" },
        default: null,
        timeoutMs: 60_000,
        urgency: "normal",
        agent: "thread:t1" as never,
        picks: [
          { id: "tab-1", label: "Change order, signed" },
          { id: "tab-2", label: "Panel upgrade quote", detail: "harborlineelectric.com" },
        ],
      }),
    );
    const pending = yield* waitForAsks(human, 1);
    expect(pending[0]?.ask.picks).toHaveLength(2);
    expect(pending[0]?.ask.picks?.[1]?.label).toBe("Panel upgrade quote");
    yield* human.answer({
      askId: pending[0]!.ask.id,
      answeredOn: "browser",
      value: "tab-2",
      batch: null,
      remember: "none",
      answeredAt: "2026-01-01T00:00:00.000Z" as never,
      undoableUntil: null,
    });
    yield* Fiber.join(fiber);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a settled ask leaves a receipt", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    const fiber = yield* Effect.forkChild(
      human.ask({
        question: "Send the Kincaid invoice?",
        kind: confirmKind,
        default: false,
        timeoutMs: 60_000,
        urgency: "normal",
        agent: "thread:t1" as never,
      }),
    );
    const pending = yield* waitForAsks(human, 1);
    yield* human.answer({
      askId: pending[0]!.ask.id,
      answeredOn: "browser",
      value: true,
      batch: null,
      remember: "none",
      answeredAt: "2026-01-01T00:00:00.000Z" as never,
      undoableUntil: null,
    });
    yield* Fiber.join(fiber);
    const receipts = yield* human.receipts();
    const receipt = receipts.find((entry) => entry.ask.id === pending[0]!.ask.id);
    expect(receipt?.status).toBe("answered");
    expect(receipt?.answer?.value).toBe(true);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("Stop all ends every open ask, whoever asked", () =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    const fiber = yield* Effect.forkChild(
      human.ask({
        question: "Send the invoice?",
        kind: confirmKind,
        default: false,
        timeoutMs: 600_000,
        urgency: "normal",
        agent: "client:outside" as never,
        runId: null,
        threadId: null,
      }),
    );
    yield* waitForAsks(human, 1);
    yield* human.stopAllAsks;
    expect(yield* human.pending()).toEqual([]);
    expect((yield* Fiber.join(fiber)).answeredOn).toBe("timeout");
  }).pipe(Effect.provide(testLayer)),
);
