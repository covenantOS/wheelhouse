import type { NativeWindowRef, ThreadId, VisionScope } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { NativeHost, layer as hostLayer } from "../native/NativeHost.ts";
import { CAPTURE_TTL_MS, Vision, layer as visionLayer } from "./VisionService.ts";

const WIN = "win:5:fixture" as NativeWindowRef;
const CLAIMANT = { agent: "thread:ann", threadId: "ann" as ThreadId };
const scope: VisionScope = { _tag: "Window", window: WIN };
const tabScope: VisionScope = { _tag: "Tab", tabId: "tab-1" };

const testLayer = visionLayer.pipe(Layer.provideMerge(hostLayer));

const mark = (id: number) => ({
  id,
  box: { x: id * 24, y: 0, width: 24, height: 24 },
  source: "grid" as const,
  label: `cell ${id}`,
});

const answer = (host: NativeHost["Service"], result: unknown) =>
  Effect.gen(function* () {
    const command = yield* host.take(30_000);
    if (command === null) return null;
    yield* host.settle({ id: command.id, ok: true, result });
    return command.payload;
  });

const ready = Effect.gen(function* () {
  const host = yield* NativeHost;
  yield* host.report({ kind: "hello", host: "PC", platform: "win32" });
  return { host, vision: yield* Vision };
});

const capture = (n: number, imageBase64 = "AAAA") => ({
  imagePath: `C:\\v\\marks-${n}.png`,
  marks: [mark(1), mark(2)],
  capture: n,
  imageBase64,
});

it.effect("returns the picture, the marks and the capture number", () =>
  Effect.gen(function* () {
    const { host, vision } = yield* ready;
    const worker = yield* Effect.forkDetach(answer(host, capture(7)));
    const result = yield* vision.marks(scope);
    expect(yield* Fiber.join(worker)).toMatchObject({ op: "visionMarks", scope: { window: WIN } });
    expect(result).toMatchObject({
      capture: 7,
      imageBase64: "AAAA",
      marks: [{ id: 1 }, { id: 2 }],
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("sends a tab scope to the tab-vision command, a region with its box", () =>
  Effect.gen(function* () {
    const { host, vision } = yield* ready;
    const tab = yield* Effect.forkDetach(answer(host, capture(1)));
    yield* vision.marks(tabScope);
    expect(yield* Fiber.join(tab)).toEqual({ op: "tabMarks", tabId: "tab-1" });
    const box = { x: 4, y: 8, width: 100, height: 50 };
    const region = yield* Effect.forkDetach(answer(host, capture(2)));
    yield* vision.marks({ _tag: "Region", window: WIN, box });
    expect(yield* Fiber.join(region)).toMatchObject({ scope: { window: WIN, box } });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("passes a desktop refusal (a Wheelhouse window covers the area) straight through", () =>
  Effect.gen(function* () {
    const { host, vision } = yield* ready;
    const worker = yield* Effect.forkDetach(
      answer(host, {
        _tag: "Refused",
        code: "not-allowed",
        message: "A Wheelhouse window covers it.",
      }),
    );
    const result = yield* vision.marks(scope);
    yield* Fiber.join(worker);
    expect(result).toEqual({
      _tag: "Refused",
      code: "not-allowed",
      message: "A Wheelhouse window covers it.",
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("acts on a mark of the latest capture and claims the window for the agent", () =>
  Effect.gen(function* () {
    const { host, vision } = yield* ready;
    const marks = yield* Effect.forkDetach(answer(host, capture(3)));
    yield* vision.marks(scope);
    yield* Fiber.join(marks);
    const worker = yield* Effect.forkDetach(answer(host, { _tag: "Done", value: null }));
    const result = yield* vision.act(CLAIMANT, {
      scope,
      capture: 3,
      mark: 2,
      action: "click",
      text: null,
    });
    expect(result).toEqual({ _tag: "Done", value: null });
    expect(yield* Fiber.join(worker)).toMatchObject({ op: "visionAct", capture: 3, mark: 2 });
    expect((yield* host.leases).map((lease) => lease.agent)).toEqual(["thread:ann"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "refuses an older capture's mark after a new capture, and sends nothing to the desktop",
  () =>
    Effect.gen(function* () {
      const { host, vision } = yield* ready;
      for (const n of [3, 4]) {
        const worker = yield* Effect.forkDetach(answer(host, capture(n)));
        yield* vision.marks(scope);
        yield* Fiber.join(worker);
      }
      const stale = yield* vision.act(CLAIMANT, {
        scope,
        capture: 3,
        mark: 1,
        action: "click",
        text: null,
      });
      expect(stale).toMatchObject({
        _tag: "Refused",
        code: "node-gone",
        message: expect.stringContaining("older capture"),
      });
      expect(yield* host.take(0)).toBeNull();
      const unknown = yield* vision.act(CLAIMANT, {
        scope,
        capture: 4,
        mark: 99,
        action: "click",
        text: null,
      });
      expect(unknown).toMatchObject({
        _tag: "Refused",
        message: expect.stringContaining("Mark 99"),
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect("refuses marks that were never captured or sat past the time limit", () =>
  Effect.gen(function* () {
    const { host, vision } = yield* ready;
    const none = yield* vision.act(CLAIMANT, {
      scope,
      capture: 1,
      mark: 1,
      action: "click",
      text: null,
    });
    expect(none).toMatchObject({
      code: "node-gone",
      message: expect.stringContaining("vision_marks first"),
    });
    const worker = yield* Effect.forkDetach(answer(host, capture(1)));
    yield* vision.marks(scope);
    yield* Fiber.join(worker);
    yield* TestClock.adjust(CAPTURE_TTL_MS + 1);
    const old = yield* vision.act(CLAIMANT, {
      scope,
      capture: 1,
      mark: 1,
      action: "click",
      text: null,
    });
    expect(old).toMatchObject({ code: "node-gone", message: expect.stringContaining("stale") });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("refuses input while Will is typing, before it reaches the desktop", () =>
  Effect.gen(function* () {
    const { host, vision } = yield* ready;
    const worker = yield* Effect.forkDetach(answer(host, capture(1)));
    yield* vision.marks(scope);
    yield* Fiber.join(worker);
    yield* host.report({ kind: "input" });
    const result = yield* vision.act(CLAIMANT, {
      scope,
      capture: 1,
      mark: 1,
      action: "type",
      text: "x",
    });
    expect(result).toMatchObject({ _tag: "Refused", code: "human-active" });
    expect(yield* host.take(0)).toBeNull();
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a tab act needs no window lease and goes to the tab-vision command", () =>
  Effect.gen(function* () {
    const { host, vision } = yield* ready;
    const marks = yield* Effect.forkDetach(answer(host, capture(5)));
    yield* vision.marks(tabScope);
    yield* Fiber.join(marks);
    const worker = yield* Effect.forkDetach(answer(host, { _tag: "Done", value: null }));
    yield* vision.act(CLAIMANT, {
      scope: tabScope,
      capture: 5,
      mark: 1,
      action: "doubleClick",
      text: null,
    });
    expect(yield* Fiber.join(worker)).toMatchObject({
      op: "tabAct",
      tabId: "tab-1",
      action: "doubleClick",
    });
    expect(yield* host.leases).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);
