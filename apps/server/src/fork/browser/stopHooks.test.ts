import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";

import { AgentControl } from "./agents/AgentControl.ts";
import { layerHarness, makeRecorder } from "./agents/testkit.ts";

it.effect("Stop all runs every registered hook, from any surface, until its scope closes", () =>
  Effect.gen(function* () {
    const control = yield* AgentControl;
    const ran: Array<string> = [];
    const scope = yield* Scope.make();
    yield* control
      .onStopAll(Effect.sync(() => (ran.push("windows"), true)))
      .pipe(Scope.provide(scope));
    yield* control.onStopAll(Effect.sync(() => (ran.push("fan-outs"), true)));
    expect((yield* control.stopAll).complete).toBe(true);
    expect(ran.toSorted()).toEqual(["fan-outs", "windows"]);
    yield* Scope.close(scope, Exit.void);
    yield* control.stopAll;
    expect(ran.filter((name) => name === "windows")).toHaveLength(1);
    expect(ran.filter((name) => name === "fan-outs")).toHaveLength(2);
  }).pipe(Effect.scoped, Effect.provide(layerHarness(makeRecorder()))),
);

it.effect("a hook that answers false makes Stop incomplete", () =>
  Effect.gen(function* () {
    const control = yield* AgentControl;
    yield* control.onStopAll(Effect.succeed(false));
    expect((yield* control.stopAll).complete).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(layerHarness(makeRecorder()))),
);

it.effect("a hanging hook with a slow finalizer is cut off at 3 s", () =>
  Effect.gen(function* () {
    const control = yield* AgentControl;
    const finalizerMayEnd = yield* Deferred.make<void>();
    yield* control.onStopAll(Effect.never.pipe(Effect.ensuring(Deferred.await(finalizerMayEnd))));
    const stop = yield* Effect.forkChild(control.stopAll);
    yield* TestClock.adjust(Duration.seconds(3));
    expect((yield* Fiber.join(stop)).complete).toBe(false);
    yield* Deferred.succeed(finalizerMayEnd, undefined);
  }).pipe(Effect.scoped, Effect.provide(layerHarness(makeRecorder()))),
);
