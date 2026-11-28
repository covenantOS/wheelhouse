import type { NativeWindowRef, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { AgentControl } from "../browser/agents/AgentControl.ts";
import { NativeHost, layer, makeLayer, type NativeNodeMeta } from "./NativeHost.ts";

const WIN = "win:42:notepad" as NativeWindowRef;
const WIN2 = "win:7:calc" as NativeWindowRef;
const ANN = { agent: "thread:ann", threadId: "ann" as ThreadId };
const BOB = { agent: "thread:bob", threadId: "bob" as ThreadId };

const hello = (host: NativeHost["Service"]) =>
  host.report({ kind: "hello", host: "PC", platform: "win32" });

const takeCommand = (host: NativeHost["Service"]) => host.take(30_000);

const node = (ref: string, name = "Text"): NativeNodeMeta => ({
  ref,
  role: "edit",
  name,
  value: null,
  bounds: null,
});

it.effect("refuses dispatch until a host says hello", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    const error = yield* host.dispatch({ op: "windows" }).pipe(Effect.asVoid, Effect.flip);
    expect(error._tag).toBe("NativeHostUnavailable");
    yield* hello(host);
    expect((yield* host.hostConnected).connected).toBe(true);
  }).pipe(Effect.provide(layer)),
);

it.effect("queues a command, hands it to the poller, and resolves on settle", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* hello(host);
    const dispatched = yield* Effect.forkDetach(host.dispatch({ op: "windows" }));
    const command = yield* takeCommand(host);
    expect(command?.payload).toEqual({ op: "windows" });
    yield* host.settle({ id: command!.id, ok: true, result: [{ ref: WIN }] });
    expect(yield* Fiber.join(dispatched)).toEqual([{ ref: WIN }]);
  }).pipe(Effect.provide(layer)),
);

it.effect("passes a worker refusal through as the result", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* hello(host);
    const dispatched = yield* Effect.forkDetach(host.dispatch({ op: "snapshot", window: WIN }));
    const command = yield* takeCommand(host);
    yield* host.settle({
      id: command!.id,
      ok: true,
      refused: { _tag: "Refused", code: "elevated-app", message: "UIPI" },
    });
    expect(yield* Fiber.join(dispatched)).toEqual({
      _tag: "Refused",
      code: "elevated-app",
      message: "UIPI",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("fails a dispatch when the worker reports an error or the host stays silent", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* hello(host);
    const failing = yield* Effect.forkDetach(
      host.dispatch({ op: "windows" }).pipe(Effect.asVoid, Effect.flip),
    );
    const command = yield* takeCommand(host);
    yield* host.settle({ id: command!.id, ok: false, error: "worker crashed" });
    expect((yield* Fiber.join(failing)).message).toBe("worker crashed");

    const silent = yield* Effect.forkDetach(
      host.dispatch({ op: "windows" }, { timeoutMs: 1_000 }).pipe(Effect.asVoid, Effect.flip),
    );
    yield* Effect.yieldNow;
    yield* TestClock.adjust(1_001);
    expect((yield* Fiber.join(silent)).message).toContain("did not answer");
    expect(yield* host.take(0)).toBeNull();
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a second agent on a leased window but lets the holder act", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* host.claimWindow(WIN, ANN, "Notepad", true);
    yield* host.claimWindow(WIN, ANN, "Notepad", true);
    const refused = yield* host.claimWindow(WIN, BOB, "Notepad", false).pipe(Effect.flip);
    expect(refused).toMatchObject({ code: "input-busy" });
    yield* host.claimWindow(WIN2, BOB, "Calculator", true);
    expect((yield* host.leases).map((lease) => lease.agent).toSorted()).toEqual([
      "thread:ann",
      "thread:bob",
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("human input pauses input claims, not pattern claims, until the human resumes", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* host.report({ kind: "input" });
    expect(yield* host.paused).toBe(true);
    const blocked = yield* host.claimWindow(WIN, ANN, "Notepad", true).pipe(Effect.flip);
    expect(blocked).toMatchObject({ code: "human-active" });
    yield* host.claimWindow(WIN, ANN, "Notepad", false);
    yield* host.report({ kind: "resume" });
    yield* host.claimWindow(WIN, ANN, "Notepad", true);
  }).pipe(Effect.provide(layer)),
);

it.effect("Take over refuses the agent's input until Hand back", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* host.claimWindow(WIN, ANN, "Notepad", true);
    yield* host.report({ kind: "lease-takeover", window: WIN });
    const blocked = yield* host.claimWindow(WIN, ANN, "Notepad", true).pipe(Effect.flip);
    expect(blocked).toMatchObject({ code: "human-active" });
    yield* host.report({ kind: "lease-handback", window: WIN });
    expect((yield* host.claimWindow(WIN, ANN, "Notepad", true)).control).toBe("agent");
  }).pipe(Effect.provide(layer)),
);

it.effect("refs belong to the latest snapshot of their window only", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* host.noteSnapshot(WIN, 1, [node("n1"), node("n2")]);
    expect((yield* host.nodeOf(WIN, "n2"))?.gen).toBe(1);
    yield* host.noteSnapshot(WIN, 2, [node("n1")]);
    expect(yield* host.nodeOf(WIN, "n2")).toBeNull();
    expect((yield* host.nodeOf(WIN, "n1"))?.gen).toBe(2);
    yield* host.report({ kind: "window-closed", window: WIN });
    expect(yield* host.nodeOf(WIN, "n1")).toBeNull();
  }).pipe(Effect.provide(layer)),
);

it.effect("Stop fails pending commands, clears leases and tells the desktop to stop", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* hello(host);
    yield* host.claimWindow(WIN, ANN, "Notepad", true);
    const pending = yield* Effect.forkDetach(
      host.dispatch({ op: "windows" }).pipe(Effect.asVoid, Effect.flip),
    );
    yield* takeCommand(host);
    yield* host.stopAll();
    expect((yield* Fiber.join(pending)).message).toBe("Stopped by the user.");
    expect(yield* host.leases).toEqual([]);
    expect(yield* takeCommand(host)).toMatchObject({ payload: { op: "stop" } });
  }).pipe(Effect.provide(layer)),
);

it.effect("a chip Stop ends that agent's run, drops its leases and clears queued input", () => {
  const stopped: ThreadId[] = [];
  const control = Layer.succeed(AgentControl, {
    stopThread: (threadId: ThreadId) =>
      Effect.sync(() => {
        stopped.push(threadId);
        return { stopped: [] };
      }),
  } as never);
  return Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* hello(host);
    yield* host.claimWindow(WIN, ANN, "Notepad", true);
    yield* host.claimWindow(WIN2, BOB, "Calculator", true);
    const queued = yield* Effect.forkDetach(
      host.dispatch({ op: "windows" }).pipe(Effect.asVoid, Effect.flip),
    );
    yield* Effect.yieldNow;
    yield* host.report({ kind: "lease-stop", window: WIN });
    expect((yield* Fiber.join(queued)).message).toBe("Stopped by the user.");
    expect(stopped).toEqual(["ann"]);
    expect((yield* host.leases).map((lease) => lease.window)).toEqual([WIN2]);
    expect(yield* host.take(0)).toBeNull();
  }).pipe(Effect.provide(Layer.provideMerge(layer, control)));
});

it.effect("the sweep releases a lease that sat idle and tells the desktop to drop its ring", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* hello(host);
    yield* host.claimWindow(WIN, ANN, "Notepad", true);
    yield* TestClock.adjust(30_000);
    yield* host.claimWindow(WIN2, BOB, "Calculator", true);
    yield* TestClock.adjust(40_000);
    expect((yield* host.leases).map((lease) => lease.window)).toEqual([WIN2]);
    expect(yield* host.take(0)).toMatchObject({ payload: { op: "release", window: WIN } });
  }).pipe(Effect.provide(makeLayer({ leaseIdleMs: 60_000 }))),
);

it.effect("keeps a lease Will holds, however idle", () =>
  Effect.gen(function* () {
    const host = yield* NativeHost;
    yield* host.claimWindow(WIN, ANN, "Notepad", true);
    yield* host.report({ kind: "lease-takeover", window: WIN });
    yield* TestClock.adjust(500_000);
    expect(yield* host.sweepIdle).toEqual([]);
  }).pipe(Effect.provide(makeLayer({ leaseIdleMs: 60_000 }))),
);
