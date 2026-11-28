import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { TabLockRegistry } from "./agents/TabLockRegistry.ts";

it.effect("reclaims every idle tab lock after many distinct lends", () =>
  Effect.gen(function* () {
    const locks = new TabLockRegistry<string>();
    yield* Effect.forEach(
      Array.from({ length: 200 }, (_, index) => `tab-${index}`),
      (tabId) => locks.withPermit(tabId, Effect.yieldNow),
      { concurrency: "unbounded", discard: true },
    );
    expect(locks.size).toBe(0);
  }),
);

it.effect("a waiter crossing an idle reclaim runs once, serially, and leaves no lock", () => {
  const locks = new TabLockRegistry<string>();
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();
  const running: Array<string> = [];
  return Effect.gen(function* () {
    const first = yield* Effect.forkChild(
      locks.withPermit(
        "tab",
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.ensuring(Effect.sync(() => running.push("first"))),
        ),
      ),
    );
    yield* Deferred.await(entered);
    const second = yield* Effect.forkChild(
      locks.withPermit(
        "tab",
        Effect.sync(() => running.push("second")),
      ),
    );
    yield* Effect.yieldNow;
    expect(running).toEqual([]);
    expect(locks.size).toBe(1);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(first);
    yield* Fiber.join(second);
    expect(running).toEqual(["first", "second"]);
    expect(locks.size).toBe(0);
    yield* locks.withPermit(
      "tab",
      Effect.sync(() => running.push("third")),
    );
    expect(running).toEqual(["first", "second", "third"]);
    expect(locks.size).toBe(0);
  });
});
