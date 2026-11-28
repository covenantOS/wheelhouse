import { describe, expect, it } from "@effect/vitest";
import { type AgentLeaseId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import {
  ADOPT_TIMEOUT_MS,
  AgentControl,
  ATTEMPT_SETTLE_TIMEOUT_MS,
  STOP_DRAIN_TIMEOUT_MS,
} from "./agents/AgentControl.ts";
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
  threadScope,
  WILL_ITEM,
  WILL_TAB,
} from "./agents/testkit.ts";

const FIRST_THREAD = ThreadId.make("local-thread-a");
const SECOND_THREAD = ThreadId.make("local-thread-b");

const run = <E, R>(
  recorder: Recorder,
  body: Effect.Effect<void, E, R>,
  desktop: Parameters<typeof connectFakeDesktop>[1] = inventory(),
  onWake?: Parameters<typeof connectFakeDesktop>[2],
) =>
  Effect.gen(function* () {
    yield* connectFakeHost(recorder);
    yield* connectFakeDesktop(recorder, desktop, onWake);
    yield* body;
  }).pipe(Effect.provide(layerHarness(recorder)));

const gate = (recorder: Recorder, map: "gates" | "runningGates", operation: string) => {
  const opened = Deferred.makeUnsafe<void>();
  recorder[map].set(operation, opened);
  return Deferred.succeed(opened, undefined);
};

const signal = (recorder: Recorder, map: "started" | "running" | "answered", operation: string) => {
  const done = Deferred.makeUnsafe<void>();
  recorder[map].set(operation, done);
  return Deferred.await(done);
};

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

describe("Stop fences the host, not only the waiting caller", () => {
  it.effect("an action the host holds before admitting it never runs once Stop returns", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const client = (yield* clientsFor)(outsideScope());
        const lent = yield* client.call("browser_request_tab", { item: "current", mode: "act" });
        const { leaseId, tabId } = lent.value as { leaseId: AgentLeaseId; tabId: string };
        const openAdmission = gate(recorder, "gates", "click");
        const started = signal(recorder, "started", "click");
        const answered = signal(recorder, "answered", "click");
        const clicking = yield* Effect.forkChild(
          client.call("browser_act", { action: "click", locator: "aria-ref=e5", tabId }),
        );
        yield* started;
        const stopping = yield* Effect.forkChild(control.stopLease(leaseId));
        expect((yield* Fiber.join(clicking)).code).toBe("stopped_by_user");
        yield* openAdmission;
        yield* Fiber.join(stopping);
        yield* answered;
        expect(recorder.performed.filter((entry) => entry.operation === "click")).toEqual([]);
        expect(recorder.released).toEqual([{ threadId: MIRROR_THREAD_ID, tabId: WILL_TAB }]);
      }),
    );
  });

  it.effect(
    "Stop cancels the running action, reports done once the host proves it ended, and the action queued behind it never runs",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const client = (yield* clientsFor)(outsideScope());
          const lent = yield* client.call("browser_request_tab", { item: "current", mode: "act" });
          const { leaseId, tabId } = lent.value as { leaseId: AgentLeaseId; tabId: string };
          recorder.runningGates.set("click", Deferred.makeUnsafe<void>());
          const running = signal(recorder, "running", "click");
          const first = yield* Effect.forkChild(
            client.call("browser_act", { action: "click", locator: "aria-ref=e5", tabId }),
          );
          yield* running;
          const queuedAnswered = signal(recorder, "answered", "type");
          const second = yield* Effect.forkChild(
            client.call("browser_act", {
              action: "type",
              locator: "aria-ref=e5",
              text: "hello",
              tabId,
            }),
          );
          yield* letOthersRun;
          const outcome = yield* control.stopLease(leaseId);
          expect(outcome).toEqual({ complete: true, unsettled: [] });
          expect(recorder.cancelled).toEqual([hostKey(MIRROR_THREAD_ID, WILL_TAB)]);
          expect((yield* Fiber.join(first)).code).toBe("stopped_by_user");
          expect((yield* Fiber.join(second)).code).toBe("stopped_by_user");
          yield* queuedAnswered;
          expect(
            recorder.performed
              .map((entry) => entry.operation)
              .filter((operation) => operation !== "evaluate" && operation !== "status"),
          ).toEqual([]);
        }),
      );
    },
  );

  it.effect(
    "Stop reports incomplete while the host cannot prove a script ended, and keeps the tab until it does",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const client = (yield* clientsFor)(outsideScope());
          const lent = yield* client.call("browser_request_tab", { item: "current", mode: "act" });
          const { leaseId, tabId } = lent.value as { leaseId: AgentLeaseId; tabId: string };
          recorder.ignoresCancel.add("evaluate");
          const finishScript = gate(recorder, "runningGates", "evaluate");
          const running = signal(recorder, "running", "evaluate");
          const evaluating = yield* Effect.forkChild(
            client.call("browser_evaluate", { expression: "await later()", tabId }),
          );
          yield* running;
          const stopping = yield* Effect.forkChild(control.stopLease(leaseId));
          yield* letOthersRun;
          yield* TestClock.adjust(Duration.millis(STOP_DRAIN_TIMEOUT_MS + 1));
          const outcome = yield* Fiber.join(stopping);
          expect(outcome.complete).toBe(false);
          expect(outcome.unsettled).toMatchObject([
            { threadId: MIRROR_THREAD_ID, tabId: WILL_TAB, reason: "running-action" },
          ]);
          expect((yield* Fiber.join(evaluating)).code).toBe("stopped_by_user");
          expect((yield* control.activity).stopping).toHaveLength(1);
          expect(recorder.released).toEqual([]);
          const host = recorder.hostTabs.get(hostKey(MIRROR_THREAD_ID, WILL_TAB))!;
          expect(host.control.controller).toBe("user");
          const relend = yield* Effect.result(lendFromPanel(FIRST_THREAD));
          expect(codeOf(relend)).toBe("browser_unavailable");
          yield* finishScript;
          yield* Deferred.succeed(host.dropped, undefined);
          yield* letOthersRun;
          expect(recorder.released).toEqual([{ threadId: MIRROR_THREAD_ID, tabId: WILL_TAB }]);
          expect(recorder.binding.get(WILL_TAB)).toBeUndefined();
          expect((yield* control.activity).stopping).toEqual([]);
          expect(codeOf(yield* Effect.result(lendFromPanel(FIRST_THREAD)))).toBe("ok");
        }),
      );
    },
  );

  it.effect(
    "moving a tab from an agent whose script has not ended is refused, and the tab stays held",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const client = (yield* clientsFor)(outsideScope());
          const lent = yield* client.call("browser_request_tab", { item: "current", mode: "act" });
          const { tabId } = lent.value as { tabId: string };
          recorder.ignoresCancel.add("evaluate");
          const finishScript = gate(recorder, "runningGates", "evaluate");
          const running = signal(recorder, "running", "evaluate");
          yield* Effect.forkChild(
            client.call("browser_evaluate", { expression: "await later()", tabId }),
          );
          yield* running;
          const moving = yield* Effect.forkChild(Effect.result(lendFromPanel(FIRST_THREAD)));
          yield* letOthersRun;
          yield* TestClock.adjust(Duration.millis(STOP_DRAIN_TIMEOUT_MS + 1));
          expect(codeOf(yield* Fiber.join(moving))).toBe("browser_unavailable");
          const host = recorder.hostTabs.get(hostKey(MIRROR_THREAD_ID, WILL_TAB))!;
          expect(host.control.controller).toBe("user");
          expect(recorder.adopted.map((entry) => entry.threadId)).toEqual([MIRROR_THREAD_ID]);
          yield* finishScript;
          yield* Deferred.succeed(host.dropped, undefined);
          yield* letOthersRun;
          expect(codeOf(yield* Effect.result(lendFromPanel(FIRST_THREAD)))).toBe("ok");
        }),
      );
    },
  );

  it.effect(
    "Stop all refuses a local thread's request the host received before it, even with no tab yet",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
          const admit = gate(recorder, "gates", "open");
          const started = signal(recorder, "started", "open");
          const opening = yield* Effect.forkChild(
            Effect.result(
              broker.invoke({
                scope: threadScope(FIRST_THREAD) as McpInvocationContext.McpThreadInvocationScope,
                operation: "open",
                input: { url: "https://example.com", open: false },
              }),
            ),
          );
          yield* started;
          const outcome = yield* control.stopAll;
          expect(outcome.complete).toBe(true);
          yield* Deferred.await(recorder.interruptedSignal);
          expect(recorder.interrupted).toContain(FIRST_THREAD);
          yield* admit;
          const opened = yield* Fiber.join(opening);
          expect(opened._tag).toBe("Failure");
          expect(recorder.performed).toEqual([]);
        }),
      );
    },
  );
});

describe("a stalled host cannot hang Stop or hold a tab", () => {
  it.effect(
    "Stop all returns while an adoption stalls, and the tab frees once the host answers",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const held = holdStep(recorder, "adopt");
          const lending = yield* Effect.forkChild(Effect.result(lendFromPanel(FIRST_THREAD)));
          yield* held.reached;
          const stopping = yield* Effect.forkChild(control.stopAll);
          yield* letOthersRun;
          yield* TestClock.adjust(Duration.millis(ATTEMPT_SETTLE_TIMEOUT_MS + 1));
          const outcome = yield* Fiber.join(stopping);
          expect(codeOf(yield* Fiber.join(lending))).toBe("stopped_by_user");
          expect(outcome.complete).toBe(false);
          expect(outcome.unsettled).toMatchObject([
            { threadId: FIRST_THREAD, tabId: WILL_TAB, reason: "lend-in-progress" },
          ]);
          expect(recorder.binding.get(WILL_TAB)).toBeUndefined();
          expect(codeOf(yield* Effect.result(lendFromPanel(SECOND_THREAD)))).toBe(
            "browser_unavailable",
          );
          yield* held.open;
          yield* letOthersRun;
          expect([...recorder.sessions]).toEqual([]);
          expect((yield* control.activity).stopping).toEqual([]);
          expect(codeOf(yield* Effect.result(lendFromPanel(SECOND_THREAD)))).toBe("ok");
        }),
      );
    },
  );

  it.effect("a lend whose adoption stalls fails in bounded time and gives the tab back", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const held = holdStep(recorder, "adopt");
        const lending = yield* Effect.forkChild(Effect.result(lendFromPanel(FIRST_THREAD)));
        yield* held.reached;
        yield* letOthersRun;
        yield* TestClock.adjust(Duration.millis(ADOPT_TIMEOUT_MS + 1));
        expect(codeOf(yield* Fiber.join(lending))).toBe("browser_unavailable");
        expect(recorder.binding.get(WILL_TAB)).toBeUndefined();
        yield* held.open;
        yield* letOthersRun;
        expect([...recorder.sessions]).toEqual([]);
        expect(codeOf(yield* Effect.result(lendFromPanel(FIRST_THREAD)))).toBe("ok");
      }),
    );
  });
});

describe("a lend in progress cannot outlive Stop all", () => {
  it.effect.each(["bind", "adopt"] as const)(
    "Stop all while two lends wait on %s leaves no lease, binding or preview session",
    (step) => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const held = holdStep(recorder, step);
          const first = yield* Effect.forkChild(Effect.result(lendFromPanel(FIRST_THREAD)));
          const second = yield* Effect.forkChild(Effect.result(lendFromPanel(SECOND_THREAD)));
          yield* held.reached;
          yield* letOthersRun;
          const stopping = yield* Effect.forkChild(control.stopAll);
          yield* letOthersRun;
          yield* held.open;
          const outcomes = [yield* Fiber.join(first), yield* Fiber.join(second)];
          yield* Fiber.join(stopping);
          yield* letOthersRun;
          expect(outcomes.map(codeOf)).toEqual(["stopped_by_user", "stopped_by_user"]);
          expect((yield* control.activity).leases).toEqual([]);
          expect(recorder.binding.get(WILL_TAB)).toBeUndefined();
          expect([...recorder.sessions]).toEqual([]);
          const again = yield* Effect.result(lendFromPanel(FIRST_THREAD));
          expect(codeOf(again)).toBe("ok");
        }),
      );
    },
  );

  it.effect("Stop all while a lend waits for a sleeping tab to wake ends that lend", () => {
    const recorder = makeRecorder();
    const asleep = inventory({
      items: inventory().items.map((item) =>
        item.itemId === WILL_ITEM ? { ...item, tabId: null } : item,
      ),
    });
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const held = holdStep(recorder, "wake");
        const lending = yield* Effect.forkChild(Effect.result(lendFromPanel(FIRST_THREAD)));
        yield* held.reached;
        yield* control.stopAll;
        yield* held.open;
        expect(codeOf(yield* Fiber.join(lending))).toBe("stopped_by_user");
        yield* letOthersRun;
        expect((yield* control.activity).leases).toEqual([]);
        expect(recorder.binding.get(WILL_TAB)).toBeUndefined();
      }),
      asleep,
      () => inventory({}, 2),
    );
  });
});

describe("two lends of one tab", () => {
  it.effect("leave the later lease bound on the desktop and only its preview session open", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const held = holdStep(recorder, "bind");
        const first = yield* Effect.forkChild(Effect.result(lendFromPanel(FIRST_THREAD)));
        const second = yield* Effect.forkChild(Effect.result(lendFromPanel(SECOND_THREAD)));
        yield* held.reached;
        yield* letOthersRun;
        yield* held.open;
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        yield* letOthersRun;
        const leases = (yield* control.activity).leases;
        expect(leases).toHaveLength(1);
        const winner = leases[0]!.principal;
        const winnerThread = winner._tag === "Thread" ? winner.threadId : "";
        expect(recorder.binding.get(WILL_TAB)?.threadId).toBe(winnerThread);
        expect([...recorder.sessions]).toEqual([hostKey(winnerThread, WILL_TAB)]);
      }),
    );
  });
});

describe("a stopped outside client", () => {
  it.effect("stays stopped in a fresh OAuth session until the user resumes it", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const as = yield* clientsFor;
        expect((yield* as(outsideScope("oauth-session-1")).call("browser_tabs", {})).ok).toBe(true);
        yield* control.stopAll;
        const fresh = yield* as(outsideScope("oauth-session-2")).call("browser_tabs", {});
        expect(fresh.code).toBe("stopped_by_user");
        const grants = yield* control.listGrants;
        expect(grants).toHaveLength(1);
        yield* control.revokeGrant(grants[0]!.clientId);
        const afterRevoke = yield* as(outsideScope("oauth-session-3")).call("browser_tabs", {});
        expect(afterRevoke.ok).toBe(false);
        yield* control.resumeGrant(grants[0]!.clientId);
        expect((yield* as(outsideScope("oauth-session-4")).call("browser_tabs", {})).ok).toBe(true);
        const other = yield* as(outsideScope("oauth-session-5", "full-access", "Codex")).call(
          "browser_tabs",
          {},
        );
        expect(other.ok).toBe(true);
      }),
    );
  });
});

describe("a mirror thread lent a tab from the panel", () => {
  it.effect("is its outside client, and stopping the client refuses the lend", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const as = yield* clientsFor;
        expect((yield* as(outsideScope()).call("browser_tabs", {})).ok).toBe(true);
        const lease = yield* lendFromPanel(MIRROR_THREAD_ID);
        expect(lease.principal._tag).toBe("OutsideClient");
        yield* control.stopLease(lease.leaseId);
        expect((yield* control.listGrants)[0]?.state).toBe("stopped");
        expect(codeOf(yield* Effect.result(lendFromPanel(MIRROR_THREAD_ID)))).toBe(
          "stopped_by_user",
        );
      }),
    );
  });
});

describe("closing a lent tab's preview from its thread", () => {
  it.effect("returns the lease and clears the desktop binding, leaving the tab open", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const lease = yield* lendFromPanel(FIRST_THREAD);
        expect(recorder.binding.get(WILL_TAB)?.threadId).toBe(FIRST_THREAD);
        yield* emitPreviewEvent(recorder, {
          type: "closed",
          threadId: FIRST_THREAD,
          tabId: WILL_TAB,
          createdAt: "2026-11-16T00:00:00.000Z",
          serverEpoch: "epoch-1",
          revision: 7,
        });
        yield* letOthersRun;
        expect((yield* control.activity).leases).toEqual([]);
        expect(recorder.binding.get(WILL_TAB)).toBeUndefined();
        const audit = yield* control.listAudit({});
        expect(
          audit.some((entry) => entry.operation === "return" && entry.reason === "preview_closed"),
        ).toBe(true);
        expect(lease.tabId).toBe(WILL_TAB);
      }),
    );
  });
});
