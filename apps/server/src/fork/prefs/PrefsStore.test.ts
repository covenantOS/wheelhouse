import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { HABIT_PROMOTE_AT, openPrefsStore } from "./PrefsStore.ts";

const ORIGIN = "https://app.gohighlevel.com";
const AT = "2026-11-17T00:00:00.000Z";

it.effect("stores, overwrites and removes a preference", () =>
  Effect.gen(function* () {
    const store = yield* openPrefsStore(":memory:");
    yield* store.set(ORIGIN, "account", "demo@example.com", "will", AT);
    yield* store.set(ORIGIN, "account", "teammate@example.com", "will", AT);
    yield* store.set(ORIGIN, "defaults", { timezone: "America/New_York" }, "answer", AT);
    const rows = yield* store.read(ORIGIN);
    expect(rows.map((row) => [row.key, row.value, row.source])).toEqual([
      ["account", "teammate@example.com", "will"],
      ["defaults", { timezone: "America/New_York" }, "answer"],
    ]);
    yield* store.remove(ORIGIN, "account");
    expect((yield* store.read(ORIGIN)).map((row) => row.key)).toEqual(["defaults"]);
    expect(yield* store.origins()).toEqual([ORIGIN]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "promotes a repeated answer into a habit preference but never overrides explicit user prefs",
  () =>
    Effect.gen(function* () {
      const store = yield* openPrefsStore(":memory:");
      for (let index = 1; index < HABIT_PROMOTE_AT; index += 1) {
        const step = yield* store.learn(ORIGIN, "calendar", "Work", AT);
        expect(step.promoted).toBe(false);
      }
      expect((yield* store.read(ORIGIN)).length).toBe(0);
      const last = yield* store.learn(ORIGIN, "calendar", "Work", AT);
      expect(last.promoted).toBe(true);
      expect((yield* store.read(ORIGIN))[0]).toMatchObject({
        key: "calendar",
        value: "Work",
        source: "habit",
      });
      yield* store.set(ORIGIN, "calendar", "Personal", "will", AT);
      for (let index = 0; index < HABIT_PROMOTE_AT + 1; index += 1) {
        yield* store.learn(ORIGIN, "calendar", "Work", AT);
      }
      expect((yield* store.read(ORIGIN))[0]).toMatchObject({ value: "Personal", source: "will" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
