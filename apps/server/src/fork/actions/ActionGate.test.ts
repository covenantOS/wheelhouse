import { expect, it } from "@effect/vitest";
import type { AgentAction, SpeedMode } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import { makeActionGate } from "./ActionGate.ts";

const action = {
  stepId: "step-1",
  runId: "run-1",
  agent: "thread:t1",
  toolName: "browser_act",
  operation: "click",
  target: { _tag: "Tab", tabId: "tab-1", origin: "https://example.com" },
  risk: "input",
  reversibility: "reversible",
  argsRedacted: {},
  preview: null,
  declaredOrigins: [],
  requestedAt: "2026-11-17T12:00:00.000Z",
} as unknown as AgentAction;

const target = { x: 10, y: 20, width: 120, height: 32, typedText: "shown-masked" };

it.effect("schedules every timed ghost profile within 20 ms of its contract", () =>
  Effect.gen(function* () {
    const gate = yield* makeActionGate;
    for (const [speed, expected] of [
      ["lightning", 0],
      ["quick", 150],
      ["normal", 400],
      ["careful", 1900],
    ] as ReadonlyArray<readonly [SpeedMode, number]>) {
      const before = yield* Clock.currentTimeMillis;
      if (speed === "lightning") {
        yield* gate.gate(action, 0, speed, true, null);
        expect(yield* Clock.currentTimeMillis).toBe(before);
        continue;
      }
      const frames = yield* Stream.take(gate.events, 2).pipe(
        Stream.mapEffect((event) =>
          Clock.currentTimeMillis.pipe(Effect.map((time) => ({ event, time }))),
        ),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      const running = yield* gate
        .gate(action, 0, speed, true, target)
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust(Duration.millis(expected + 10));
      yield* Fiber.join(running);
      const recorded = yield* Fiber.join(frames);
      const shown = recorded.find(({ event }) => event._tag === "Ghost" && event.phase === "show");
      const hidden = recorded.find(({ event }) => event._tag === "Ghost" && event.phase === "hide");
      const duration = hidden!.time - shown!.time;
      expect(duration).toBeGreaterThanOrEqual(expected);
      expect(duration - expected).toBeLessThanOrEqual(20);
      expect(shown?.event).toMatchObject({ _tag: "Ghost", target: { typedText: "••••••••••••" } });
    }
  }),
);

it.effect("applies global, agent, origin and run speed scopes", () =>
  Effect.gen(function* () {
    const gate = yield* makeActionGate;
    expect(gate.speedFor(action)).toBe("normal");
    yield* gate.setSpeed({}, "quick");
    expect(gate.speedFor(action)).toBe("quick");
    yield* gate.setSpeed({ agent: action.agent }, "careful");
    expect(gate.speedFor(action)).toBe("careful");
    yield* gate.setSpeed({ origin: "https://example.com" }, "step");
    expect(gate.speedFor(action)).toBe("step");
    yield* gate.setSpeed({ runKey: "run-1" }, "lightning");
    expect(gate.speedFor(action)).toBe("lightning");
  }),
);

it.effect("Careful vetoes during its window instead of executing", () =>
  Effect.gen(function* () {
    const gate = yield* makeActionGate;
    const running = yield* gate
      .gate(action, 0, "careful", true, target)
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust(Duration.millis(400));
    yield* gate.veto("run-1");
    expect((yield* Fiber.join(running)).skipped).toBe(true);
    expect(yield* Clock.currentTimeMillis).toBe(400);
  }),
);
