import { describe, expect, it } from "@effect/vitest";
import type { AgentLeaseId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { AgentControl } from "./agents/AgentControl.ts";
import {
  connectFakeDesktop,
  clientsFor,
  connectFakeHost,
  layerHarness,
  makeRecorder,
  MIRROR_THREAD_ID,
  outsideScope,
  WILL_TAB,
} from "./agents/testkit.ts";

describe("outside OAuth client in the user's tab", () => {
  it.effect(
    "lends, snapshots, clicks a ref, yields to a human click, and Stop returns the tab and fails the next call at once",
    () => {
      const recorder = makeRecorder();
      return Effect.gen(function* () {
        yield* connectFakeHost(recorder);
        yield* connectFakeDesktop(recorder);
        const control = yield* AgentControl;
        const { call, read } = (yield* clientsFor)(outsideScope());
        const lent = yield* call("browser_request_tab", { item: "current", mode: "act" });
        expect(lent.ok).toBe(true);
        const { leaseId, tabId } = lent.value as { leaseId: AgentLeaseId; tabId: string };
        expect(tabId).toBe(WILL_TAB);
        expect(recorder.adopted).toEqual([
          { threadId: MIRROR_THREAD_ID, tabId: WILL_TAB, mode: "act" },
        ]);
        expect(recorder.binds.at(-1)?.serverTab).toEqual({
          threadId: MIRROR_THREAD_ID,
          tabId: WILL_TAB,
        });

        const page = yield* read({ tabId });
        expect(page.ok).toBe(true);
        expect(recorder.requests.at(-1)).toMatchObject({
          operation: "snapshot",
          threadId: MIRROR_THREAD_ID,
          tabId: WILL_TAB,
          tabIdExplicit: true,
          input: { pixelsRequired: false },
        });

        const clicked = yield* call("browser_act", {
          action: "click",
          locator: "aria-ref=e5",
          tabId,
        });
        expect(clicked.ok).toBe(true);
        expect(recorder.requests.at(-1)).toMatchObject({
          operation: "activate",
          input: { action: "click", input: { locator: "aria-ref=e5" } },
        });

        const clickGate = yield* Deferred.make<void>();
        const clickStarted = yield* Deferred.make<void>();
        recorder.gates.set("click", clickGate);
        recorder.started.set("click", clickStarted);
        const inFlight = yield* Effect.forkChild(
          call("browser_act", { action: "click", locator: "aria-ref=e5", tabId }),
        );
        yield* Deferred.await(clickStarted);
        yield* control.humanInput(WILL_TAB);
        const interrupted = yield* Fiber.join(inFlight);
        expect(interrupted.code).toBe("human_control");
        const requestsBefore = recorder.requests.length;
        const refused = yield* call("browser_act", {
          action: "click",
          locator: "aria-ref=e5",
          tabId,
        });
        expect(refused.code).toBe("human_control");
        expect(recorder.requests.length).toBe(requestsBefore);
        expect((yield* read({ tabId })).ok).toBe(true);
        expect((yield* control.activity).leases[0]?.state).toBe("human-control");

        const heldClickAnswered = yield* Deferred.make<void>();
        recorder.answered.set("click", heldClickAnswered);
        yield* Deferred.succeed(clickGate, undefined);
        yield* Deferred.await(heldClickAnswered);
        expect(recorder.performed.filter((entry) => entry.operation === "click")).toHaveLength(1);
        yield* control.handBack(leaseId);
        const stopGate = yield* Deferred.make<void>();
        const stopStarted = yield* Deferred.make<void>();
        recorder.gates.set("click", stopGate);
        recorder.started.set("click", stopStarted);
        const working = yield* Effect.forkChild(
          call("browser_act", { action: "click", locator: "aria-ref=e5", tabId }),
        );
        yield* Deferred.await(stopStarted);
        const stoppedAt = yield* Clock.currentTimeMillis;
        const clicksBefore = recorder.performed.filter(
          (entry) => entry.operation === "click",
        ).length;
        const answered = yield* Deferred.make<void>();
        recorder.answered.set("click", answered);
        const stopping = yield* Effect.forkChild(control.stopLease(leaseId));
        const cut = yield* Fiber.join(working);
        const next = yield* read({ tabId });
        expect(cut.code).toBe("stopped_by_user");
        expect(next.code).toBe("stopped_by_user");
        expect(yield* Clock.currentTimeMillis).toBe(stoppedAt);
        yield* Deferred.succeed(stopGate, undefined);
        yield* Fiber.join(stopping);
        yield* Deferred.await(answered);
        expect(recorder.performed.filter((entry) => entry.operation === "click")).toHaveLength(
          clicksBefore,
        );
        expect(recorder.released).toEqual([{ threadId: MIRROR_THREAD_ID, tabId: WILL_TAB }]);
        expect(recorder.binds.at(-1)).toMatchObject({ tabId: WILL_TAB, serverTab: null });
        expect((yield* control.activity).leases).toEqual([]);

        const again = yield* call("browser_request_tab", { item: "current", mode: "read" });
        expect(again.code).toBe("stopped_by_user");
        expect((yield* control.listGrants)[0]?.state).toBe("stopped");

        const audit = yield* control.listAudit({});
        const operations = audit.map((entry) => entry.operation);
        expect(operations).toEqual(
          expect.arrayContaining(["grant", "lend", "take-over", "hand-back", "stop"]),
        );
        for (const entry of audit) {
          expect(entry.origin === null || entry.origin === "https://mail.example.com").toBe(true);
        }

        yield* control.resumeGrant((yield* control.listGrants)[0]!.clientId);
        expect((yield* call("browser_request_tab", { item: "current", mode: "read" })).ok).toBe(
          true,
        );
      }).pipe(Effect.provide(layerHarness(recorder)));
    },
  );
});
