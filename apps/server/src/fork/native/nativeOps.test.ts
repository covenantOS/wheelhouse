import type { NativeWindowRef, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { NativeHost, layer } from "./NativeHost.ts";
import { actOnNode, launchApp, listWindows, readNodeValue, snapshotWindow } from "./nativeOps.ts";

const WIN = "win:42:notepad" as NativeWindowRef;
const ANN = { agent: "thread:ann", threadId: "ann" as ThreadId };
const WINDOW = {
  ref: WIN,
  app: "Notepad",
  title: "Untitled",
  pid: 42,
  bounds: { x: 0, y: 0, width: 400, height: 300 },
  elevated: false,
};
const SNAPSHOT = {
  window: WINDOW,
  nodes: [
    {
      ref: "n1",
      parentRef: null,
      role: "edit",
      name: "Text",
      value: "hi",
      states: [],
      bounds: null,
    },
  ],
  truncated: false,
  generation: 3,
};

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
  return host;
});

const snapshotted = (host: NativeHost["Service"]) =>
  Effect.gen(function* () {
    const worker = yield* Effect.forkDetach(answer(host, SNAPSHOT));
    yield* snapshotWindow(WIN);
    yield* Fiber.join(worker);
  });

it.effect("a snapshot keeps its refs so a later act can name the generation", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    yield* snapshotted(host);
    expect(yield* host.nodeOf(WIN, "n1")).toMatchObject({ gen: 3, node: { name: "Text" } });
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a ref that is not in the latest snapshot without asking the desktop", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    yield* snapshotted(host);
    const result = yield* actOnNode(ANN, { window: WIN, ref: "n9", action: "press", value: null });
    expect(result).toMatchObject({ _tag: "Refused", code: "node-gone" });
    expect(yield* host.take(0)).toBeNull();
  }).pipe(Effect.provide(layer)),
);

it.effect("sends the generation with an act and returns the worker's answer", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    yield* snapshotted(host);
    const worker = yield* Effect.forkDetach(answer(host, { _tag: "Done", value: "typed" }));
    const result = yield* actOnNode(ANN, {
      window: WIN,
      ref: "n1",
      action: "setValue",
      value: "typed",
    });
    expect(result).toEqual({ _tag: "Done", value: "typed" });
    expect(yield* Fiber.join(worker)).toMatchObject({
      op: "act",
      generation: 3,
      input: { ref: "n1", action: "setValue", value: "typed" },
    });
    expect((yield* host.leases).map((lease) => lease.agent)).toEqual(["thread:ann"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses input while Will types but still allows a pattern action", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    yield* snapshotted(host);
    yield* host.report({ kind: "input" });
    const typed = yield* actOnNode(ANN, { window: WIN, ref: "n1", action: "typeText", value: "x" });
    expect(typed).toMatchObject({ _tag: "Refused", code: "human-active" });
    expect(yield* host.take(0)).toBeNull();
    const worker = yield* Effect.forkDetach(answer(host, { _tag: "Done", value: null }));
    const pressed = yield* actOnNode(ANN, { window: WIN, ref: "n1", action: "press", value: null });
    expect(pressed._tag).toBe("Done");
    yield* Fiber.join(worker);
  }).pipe(Effect.provide(layer)),
);

it.effect("an elevated-app refusal gives the window back so no ring is left on it", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    yield* snapshotted(host);
    const worker = yield* Effect.forkDetach(
      answer(host, { _tag: "Refused", code: "elevated-app", message: "UIPI blocks it." }),
    );
    const result = yield* actOnNode(ANN, { window: WIN, ref: "n1", action: "click", value: null });
    yield* Fiber.join(worker);
    expect(result).toMatchObject({
      _tag: "Refused",
      code: "elevated-app",
      message: "UIPI blocks it.",
    });
    expect(yield* host.leases).toEqual([]);
    expect(yield* host.take(0)).toMatchObject({ payload: { op: "release", window: WIN } });
  }).pipe(Effect.provide(layer)),
);

it.effect("a snapshot refusal comes back as a value, with no refs kept", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    const worker = yield* Effect.forkDetach(
      answer(host, { _tag: "Refused", code: "elevated-app", message: "UIPI blocks it." }),
    );
    const result = yield* snapshotWindow(WIN);
    yield* Fiber.join(worker);
    expect(result).toMatchObject({ _tag: "Refused", code: "elevated-app" });
    expect(yield* host.nodeOf(WIN, "n1")).toBeNull();
  }).pipe(Effect.provide(layer)),
);

it.effect("reads a node's value for a postcondition, and nothing for an unknown ref", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    expect(yield* readNodeValue(WIN, "n1")).toBeNull();
    yield* snapshotted(host);
    const worker = yield* Effect.forkDetach(answer(host, { _tag: "Done", value: "hi" }));
    expect(yield* readNodeValue(WIN, "n1")).toBe("hi");
    expect(yield* Fiber.join(worker)).toMatchObject({ op: "read", generation: 3 });
  }).pipe(Effect.provide(layer)),
);

it.effect("lists windows and launches an app, and fails honestly on an unreadable answer", () =>
  Effect.gen(function* () {
    const host = yield* ready;
    const listing = yield* Effect.forkDetach(answer(host, [WINDOW]));
    expect(yield* listWindows()).toEqual([WINDOW]);
    yield* Fiber.join(listing);
    const launch = yield* Effect.forkDetach(answer(host, { window: WINDOW }));
    expect(yield* launchApp("notepad")).toEqual({ window: WINDOW });
    expect(yield* Fiber.join(launch)).toEqual({ op: "launch", query: "notepad" });
    const blocked = yield* Effect.forkDetach(
      answer(host, { _tag: "Refused", code: "not-allowed", message: "Not on the allowlist." }),
    );
    expect(yield* launchApp("powershell")).toMatchObject({ _tag: "Refused", code: "not-allowed" });
    yield* Fiber.join(blocked);
    const garbled = yield* Effect.forkDetach(answer(host, { nope: true }));
    const failure = yield* listWindows().pipe(Effect.asVoid, Effect.flip);
    yield* Fiber.join(garbled);
    expect(failure.message).toContain("could not read");
  }).pipe(Effect.provide(layer)),
);
