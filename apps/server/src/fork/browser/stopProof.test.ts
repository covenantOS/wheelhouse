import { describe, expect, it } from "@effect/vitest";
import { type AgentLeaseId, PreviewTabId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { SessionControl } from "../../preview/SessionControl.ts";
import { AgentControl, HOLD_RETRY_MS } from "./agents/AgentControl.ts";
import {
  clientsFor,
  connectFakeDesktop,
  connectFakeHost,
  emitPreviewEvent,
  ENVIRONMENT_ID,
  holdStep,
  hostKey,
  inventory,
  layerHarness,
  letOthersRun,
  makeRecorder,
  MIRROR_THREAD_ID,
  outsideScope,
  type Recorder,
  WILL_ITEM,
  WILL_TAB,
} from "./agents/testkit.ts";

const LOCAL_THREAD = ThreadId.make("local-thread-a");
const OTHER_THREAD = ThreadId.make("local-thread-b");
const BACKGROUND_TAB = PreviewTabId.make("agent-tab-1");
const TEN_MINUTES = Duration.minutes(10);

const run = <E, R>(recorder: Recorder, body: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    yield* connectFakeHost(recorder);
    yield* connectFakeDesktop(recorder, inventory());
    yield* body;
  }).pipe(Effect.provide(layerHarness(recorder)));

const lendToOutsideClient = Effect.gen(function* () {
  const client = (yield* clientsFor)(outsideScope());
  const lent = yield* client.call("browser_request_tab", { item: "current", mode: "act" });
  const { leaseId, tabId } = lent.value as { leaseId: AgentLeaseId; tabId: string };
  return { client, leaseId, tabId };
});

const lendFromPanel = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const control = yield* AgentControl;
    const caller = yield* control.threadCaller(
      { threadId, providerInstanceId: null },
      ENVIRONMENT_ID,
    );
    return yield* control.lendFromUser(
      {
        itemId: WILL_ITEM,
        mode: "act",
        fromPanel: true,
        thread: { environmentId: ENVIRONMENT_ID, threadId },
      },
      caller,
    );
  });

const codeOf = (exit: { readonly _tag: string; readonly failure?: unknown }) =>
  exit._tag === "Failure" ? (exit.failure as { readonly code?: string }).code : "ok";

/** The desktop reports its tabs again, without Will's tab: he closed it. */
const closeWillsTab = Effect.gen(function* () {
  const control = yield* AgentControl;
  const current = inventory();
  yield* control.pushInventory(
    inventory({ items: current.items.filter((item) => item.itemId !== WILL_ITEM) }, 2),
  );
});

const openBackgroundTab = (recorder: Recorder, threadId: ThreadId) =>
  Effect.gen(function* () {
    recorder.hostTabs.set(hostKey(threadId, BACKGROUND_TAB), {
      control: new SessionControl("agent"),
      dropped: Deferred.makeUnsafe<void>(),
    });
    yield* emitPreviewEvent(recorder, {
      type: "opened",
      threadId,
      tabId: BACKGROUND_TAB,
      createdAt: "2026-11-16T00:00:00.000Z",
      serverEpoch: "epoch-1",
      revision: 3,
      snapshot: {
        threadId,
        tabId: BACKGROUND_TAB,
        navStatus: { _tag: "Idle" },
        canGoBack: false,
        canGoForward: false,
        runtime: "server",
        automationOwner: "agent",
        updatedAt: "2026-11-16T00:00:00.000Z",
      },
    });
    yield* letOthersRun;
  });

describe("a hold the host did not give is never proof that Stop finished", () => {
  it.effect("a missing host controller stays unproven until the controller attaches", () => {
    const recorder = makeRecorder();
    return Effect.gen(function* () {
      yield* connectFakeDesktop(recorder, inventory());
      const control = yield* AgentControl;
      const { leaseId } = yield* lendToOutsideClient;
      const outcome = yield* control.stopLease(leaseId);
      expect(outcome.complete).toBe(false);
      expect(outcome.unsettled).toMatchObject([{ tabId: WILL_TAB, reason: "host-unresponsive" }]);
      expect(recorder.released).toEqual([]);
      yield* connectFakeHost(recorder);
      yield* TestClock.adjust(Duration.millis(HOLD_RETRY_MS + 1));
      yield* letOthersRun;
      expect(recorder.released).toEqual([{ threadId: MIRROR_THREAD_ID, tabId: WILL_TAB }]);
      expect((yield* control.activity).stopping).toEqual([]);
    }).pipe(Effect.provide(layerHarness(recorder)));
  });

  it.effect("Stop stays incomplete and keeps the tab until a later hold drains it", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const { leaseId } = yield* lendToOutsideClient;
        const key = hostKey(MIRROR_THREAD_ID, WILL_TAB);
        recorder.failingHolds.add(key);
        const outcome = yield* control.stopLease(leaseId);
        expect(outcome.complete).toBe(false);
        expect(outcome.unsettled).toMatchObject([
          { threadId: MIRROR_THREAD_ID, tabId: WILL_TAB, reason: "host-unresponsive" },
        ]);
        expect(recorder.released).toEqual([]);
        expect(codeOf(yield* Effect.result(lendFromPanel(LOCAL_THREAD)))).toBe(
          "browser_unavailable",
        );
        yield* TestClock.adjust(Duration.millis(HOLD_RETRY_MS * 3));
        yield* letOthersRun;
        expect((yield* control.activity).stopping).toHaveLength(1);
        recorder.failingHolds.delete(key);
        yield* TestClock.adjust(Duration.millis(HOLD_RETRY_MS + 1));
        yield* letOthersRun;
        const host = recorder.hostTabs.get(key)!;
        expect(host.control.controller).toBe("user");
        expect(recorder.released).toEqual([{ threadId: MIRROR_THREAD_ID, tabId: WILL_TAB }]);
        expect((yield* control.activity).stopping).toEqual([]);
      }),
    );
  });

  it.effect(
    "a host that never gives the hold keeps Stop incomplete until Will closes the tab",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const { leaseId } = yield* lendToOutsideClient;
          recorder.failingHolds.add(hostKey(MIRROR_THREAD_ID, WILL_TAB));
          const outcome = yield* control.stopLease(leaseId);
          expect(outcome.complete).toBe(false);
          yield* TestClock.adjust(TEN_MINUTES);
          yield* letOthersRun;
          expect((yield* control.activity).stopping).toMatchObject([
            { tabId: WILL_TAB, reason: "host-unresponsive" },
          ]);
          expect(recorder.released).toEqual([]);
          expect(recorder.binding.get(WILL_TAB)).toBeDefined();
          yield* closeWillsTab;
          yield* letOthersRun;
          expect((yield* control.activity).stopping).toEqual([]);
          expect(recorder.binding.get(WILL_TAB)).toBeUndefined();
        }),
      );
    },
  );

  it.effect(
    "Stop all on a background tab whose hold fails stays incomplete until it closes",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          yield* openBackgroundTab(recorder, LOCAL_THREAD);
          recorder.failingHolds.add(hostKey(LOCAL_THREAD, BACKGROUND_TAB));
          const outcome = yield* control.stopAll;
          expect(outcome.complete).toBe(false);
          expect(outcome.unsettled).toMatchObject([
            { threadId: LOCAL_THREAD, tabId: BACKGROUND_TAB, reason: "host-unresponsive" },
          ]);
          yield* TestClock.adjust(TEN_MINUTES);
          yield* letOthersRun;
          expect((yield* control.activity).stopping).toHaveLength(1);
          yield* emitPreviewEvent(recorder, {
            type: "closed",
            threadId: LOCAL_THREAD,
            tabId: BACKGROUND_TAB,
            createdAt: "2026-11-16T00:00:00.000Z",
            serverEpoch: "epoch-1",
            revision: 4,
          });
          yield* letOthersRun;
          expect((yield* control.activity).stopping).toEqual([]);
        }),
      );
    },
  );

  it.effect("stopping an agent again while it is still stopping lists its tab once", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        yield* openBackgroundTab(recorder, LOCAL_THREAD);
        recorder.failingHolds.add(hostKey(LOCAL_THREAD, BACKGROUND_TAB));
        for (let round = 0; round < 5; round++) {
          yield* control.stopThread(LOCAL_THREAD);
          yield* control.stopAll;
        }
        expect((yield* control.activity).stopping).toHaveLength(1);
        const attempts = recorder.holdAttempts.length;
        yield* TestClock.adjust(Duration.millis(HOLD_RETRY_MS + 1));
        yield* letOthersRun;
        expect(recorder.holdAttempts.length).toBe(attempts + 1);
      }),
    );
  });
});

describe("unproven Stop state never expires on a timer", () => {
  it.effect(
    "a script that ignores cancel keeps the tab held past any timeout, then frees it",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const { client, leaseId, tabId } = yield* lendToOutsideClient;
          recorder.ignoresCancel.add("evaluate");
          const finishScript = Deferred.makeUnsafe<void>();
          recorder.runningGates.set("evaluate", finishScript);
          const running = Deferred.makeUnsafe<void>();
          recorder.running.set("evaluate", running);
          yield* Effect.forkChild(
            client.call("browser_evaluate", { expression: "await later()", tabId }),
          );
          yield* Deferred.await(running);
          const stopping = yield* Effect.forkChild(control.stopLease(leaseId));
          yield* letOthersRun;
          yield* TestClock.adjust(TEN_MINUTES);
          yield* letOthersRun;
          expect((yield* Fiber.join(stopping)).complete).toBe(false);
          yield* TestClock.adjust(TEN_MINUTES);
          yield* letOthersRun;
          const host = recorder.hostTabs.get(hostKey(MIRROR_THREAD_ID, WILL_TAB))!;
          expect(host.control.controller).toBe("user");
          expect(recorder.released).toEqual([]);
          expect((yield* control.activity).stopping).toMatchObject([
            { tabId: WILL_TAB, reason: "running-action" },
          ]);
          yield* Deferred.succeed(finishScript, undefined);
          yield* Deferred.succeed(host.dropped, undefined);
          yield* letOthersRun;
          expect(recorder.released).toEqual([{ threadId: MIRROR_THREAD_ID, tabId: WILL_TAB }]);
          expect((yield* control.activity).stopping).toEqual([]);
        }),
      );
    },
  );

  it.effect("a stalled adoption is undone whenever it finishes, even long after Stop", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const held = holdStep(recorder, "adopt");
        const lending = yield* Effect.forkChild(Effect.result(lendFromPanel(LOCAL_THREAD)));
        yield* held.reached;
        const stopping = yield* Effect.forkChild(control.stopAll);
        yield* letOthersRun;
        yield* TestClock.adjust(TEN_MINUTES);
        yield* letOthersRun;
        expect((yield* Fiber.join(stopping)).complete).toBe(false);
        expect(codeOf(yield* Fiber.join(lending))).toBe("stopped_by_user");
        yield* TestClock.adjust(TEN_MINUTES);
        yield* letOthersRun;
        expect((yield* control.activity).stopping).toMatchObject([
          { threadId: LOCAL_THREAD, tabId: WILL_TAB, reason: "lend-in-progress" },
        ]);
        expect(codeOf(yield* Effect.result(lendFromPanel(OTHER_THREAD)))).toBe(
          "browser_unavailable",
        );
        yield* held.open;
        yield* letOthersRun;
        expect(recorder.adopted).toMatchObject([{ threadId: LOCAL_THREAD, tabId: WILL_TAB }]);
        expect([...recorder.sessions]).toEqual([]);
        expect((yield* control.activity).stopping).toEqual([]);
        expect(codeOf(yield* Effect.result(lendFromPanel(OTHER_THREAD)))).toBe("ok");
      }),
    );
  });

  it.effect("a stalled adoption ends when Will closes the tab", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const held = holdStep(recorder, "adopt");
        yield* Effect.forkChild(Effect.result(lendFromPanel(LOCAL_THREAD)));
        yield* held.reached;
        const stopping = yield* Effect.forkChild(control.stopAll);
        yield* letOthersRun;
        yield* TestClock.adjust(TEN_MINUTES);
        yield* Fiber.join(stopping);
        yield* closeWillsTab;
        yield* letOthersRun;
        expect((yield* control.activity).stopping).toEqual([]);
      }),
    );
  });
});
