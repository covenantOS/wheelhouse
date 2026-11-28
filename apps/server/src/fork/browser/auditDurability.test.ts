import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AgentAuditEntry,
  type AgentLeaseId,
  type AgentPrincipal,
  OutsideClientId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import {
  AgentControl,
  type AgentCaller,
  type OutsideClientIdentity,
} from "./agents/AgentControl.ts";
import {
  AgentStore,
  AgentStoreError,
  type AuditDraft,
  layerMemory,
  makeSqlite,
} from "./agents/AgentStore.ts";
import { AuditDraft as AuditDraftSchema } from "./agents/auditDraft.ts";
import {
  AuditFallback,
  type FallbackLine,
  makeFile,
  makeMemory,
  memoryFallbackState,
} from "./agents/AuditFallback.ts";
import { auditDraftOf, originOf } from "./agents/auditFields.ts";
import {
  CONTROL_WRITE_DEADLINE_MS,
  OUTAGE_REFUSAL_FLUSH_MS,
  RECOVERY_INTERVAL_MS,
} from "./agents/auditJournal.ts";
import { browserToolFailure, stoppedByUser } from "./agents/errors.ts";
import {
  approveSession,
  clientsFor,
  connectFakeDesktop,
  connectFakeHost,
  ENVIRONMENT_ID,
  hostKey,
  layerHarness,
  letOthersRun,
  makeRecorder,
  MIRROR_THREAD_ID,
  outsideScope,
  type Recorder,
  threadScope,
  WILL_TAB,
} from "./agents/testkit.ts";

const decodeDraft = Schema.decodeSync(AuditDraftSchema);
const decodeEntry = Schema.decodeEffect(AgentAuditEntry);

interface StoreControl {
  fail: boolean;
  hang: ReadonlySet<AuditDraft["operation"]>;
  readonly blocked: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

const storeControl = (): StoreControl => ({
  fail: false,
  hang: new Set(),
  blocked: Deferred.makeUnsafe<void>(),
  release: Deferred.makeUnsafe<void>(),
});

const draftsOf = (lines: ReadonlyArray<FallbackLine>) =>
  lines.flatMap((line) => (line._tag === "Grant" ? [] : [line.draft]));

/** A database that can fail every write, or hold writes of some operations until released. */
const controlledStore = (state: StoreControl) =>
  Layer.effect(
    AgentStore,
    Effect.map(AgentStore, (base) => {
      const gate = <A, E>(
        drafts: ReadonlyArray<AuditDraft>,
        write: Effect.Effect<A, E>,
      ): Effect.Effect<A, E | AgentStoreError> =>
        Effect.suspend((): Effect.Effect<A, E | AgentStoreError> => {
          if (drafts.some((draft) => state.hang.has(draft.operation)))
            return Deferred.succeed(state.blocked, undefined).pipe(
              Effect.andThen(Deferred.await(state.release)),
              Effect.andThen(write),
            );
          if (state.fail)
            return Effect.fail(new AgentStoreError({ cause: new Error("disk full") }));
          return write;
        });
      return AgentStore.of({
        ...base,
        writeAudit: (draft) => gate([draft], base.writeAudit(draft)),
        merge: (lines) => gate(draftsOf(lines), base.merge(lines)),
      });
    }),
  ).pipe(Layer.provide(layerMemory));

const run = <E, R>(
  recorder: Recorder,
  body: Effect.Effect<void, E, R>,
  store: Layer.Layer<AgentStore, AgentStoreError> = layerMemory,
  fallback = memoryFallbackState(),
) =>
  Effect.gen(function* () {
    yield* connectFakeHost(recorder);
    yield* connectFakeDesktop(recorder);
    yield* body;
  }).pipe(
    Effect.provide(
      layerHarness(recorder, store, Layer.succeed(AuditFallback, makeMemory(fallback))),
    ),
  );

const identityOf = (caller: AgentCaller): OutsideClientIdentity => {
  if (caller.principal._tag !== "OutsideClient") throw new Error("Expected an outside client");
  return {
    clientId: caller.principal.clientId,
    clientName: caller.principal.clientName,
    machine: caller.principal.machine,
    readOnly: caller.readOnly,
  };
};

const signedInCaller = (toolName: string, scope = outsideScope()) =>
  Effect.gen(function* () {
    const control = yield* AgentControl;
    const clientId = yield* approveSession(scope);
    const grant = (yield* control.listGrants).find((entry) => entry.clientId === clientId)!;
    return yield* control.outsideCaller(
      {
        clientId: grant.clientId,
        clientName: grant.clientName,
        machine: grant.machine,
        readOnly: false,
      },
      ENVIRONMENT_ID,
      toolName,
    );
  });

const fallbackDrafts = (state: ReturnType<typeof memoryFallbackState>) =>
  draftsOf([...state.current, ...state.batches.flatMap((batch) => batch.lines)]);

describe("write-ahead audit intents", () => {
  it.effect(
    "an intent is durable before the operation dispatches, and a death before its outcome is reconciled as outcome unknown",
    () => {
      const first = makeRecorder();
      const second = makeRecorder();
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const live = yield* fs.makeTempDirectoryScoped({ prefix: "slp-audit-live-" });
        const crashed = yield* fs.makeTempDirectoryScoped({ prefix: "slp-audit-crashed-" });
        const harnessAt = (recorder: Recorder, directory: string) =>
          layerHarness(
            recorder,
            Layer.effect(AgentStore, makeSqlite(path.join(directory, "agents.sqlite"))),
            Layer.effect(AuditFallback, makeFile(path.join(directory, "fallback"))),
          );
        const snapshotDisk = Effect.gen(function* () {
          for (const name of ["agents.sqlite", "agents.sqlite-wal", "agents.sqlite-shm"]) {
            const source = path.join(live, name);
            if (yield* fs.exists(source)) yield* fs.copyFile(source, path.join(crashed, name));
          }
        });
        yield* Effect.gen(function* () {
          yield* connectFakeHost(first);
          yield* connectFakeDesktop(first);
          const control = yield* AgentControl;
          const caller = yield* signedInCaller("browser_navigate");
          const result = yield* control.guard(
            caller,
            { toolName: "browser_navigate", operation: "navigate", tabId: undefined },
            () => snapshotDisk.pipe(Effect.as("navigated")),
          );
          expect(result).toBe("navigated");
        }).pipe(Effect.provide(harnessAt(first, live)), Effect.scoped);
        yield* Effect.gen(function* () {
          const control = yield* AgentControl;
          expect((yield* control.activity).audit).toEqual({
            healthy: true,
            failedAt: null,
            unknownOutcomes: 1,
          });
          const rows = yield* control.listAudit({});
          expect(rows).toContainEqual(
            expect.objectContaining({
              operation: "tool-call",
              toolName: "browser_navigate",
              result: "unknown",
              reason: "outcome-unknown",
              actionClass: "act",
              principalLabel: "Claude Code",
            }),
          );
          expect(rows.some((row) => row.result === "pending")).toBe(false);
          yield* control.clearAudit;
          expect((yield* control.activity).audit).toEqual({ healthy: true, failedAt: null });
        }).pipe(Effect.provide(harnessAt(second, crashed)), Effect.scoped);
      }).pipe(Effect.provide(NodeServices.layer));
    },
  );

  it.effect("an outcome completes its intent in place, one row per call", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const caller = yield* signedInCaller("browser_navigate");
        let pendingDuringRun: ReadonlyArray<AgentAuditEntry> = [];
        yield* control.guard(
          caller,
          { toolName: "browser_navigate", operation: "navigate", tabId: undefined },
          () =>
            control.listAudit({}).pipe(
              Effect.map((rows) => {
                pendingDuringRun = rows.filter((row) => row.result === "pending");
              }),
            ),
        );
        expect(pendingDuringRun).toHaveLength(1);
        const rows = (yield* control.listAudit({})).filter((row) => row.operation === "tool-call");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: pendingDuringRun[0]!.id, result: "ok" });
      }),
    );
  });
});

describe("no volatile audit drops", () => {
  it.effect(
    "with the database failing, agents are refused before dispatch while Stop and Take over record into the fallback and merge once",
    () => {
      const recorder = makeRecorder();
      const state = storeControl();
      const fallback = memoryFallbackState();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const client = (yield* clientsFor)(outsideScope());
          const lent = yield* client.call("browser_request_tab", { item: "current", mode: "act" });
          const { leaseId } = lent.value as { leaseId: AgentLeaseId };
          state.fail = true;
          const refused = yield* client.call("browser_open", { url: "https://example.com/a?b" });
          expect(refused.code).toBe("audit_unavailable");
          expect(recorder.performed.some((entry) => entry.operation === "open")).toBe(false);
          expect((yield* control.activity).audit).toMatchObject({ healthy: false });
          yield* control.takeOver(leaseId);
          const stopped = yield* control.stopLease(leaseId);
          expect(stopped.complete).toBe(true);
          const recorded = fallbackDrafts(fallback);
          expect(recorded.map((draft) => draft.operation)).toEqual(
            expect.arrayContaining(["take-over", "stop"]),
          );
          expect(
            fallback.current.some(
              (line) => line._tag === "Grant" && line.grant.state === "stopped",
            ),
          ).toBe(true);
          state.fail = false;
          yield* TestClock.adjust(Duration.millis(RECOVERY_INTERVAL_MS));
          expect((yield* control.activity).audit).toMatchObject({ healthy: true });
          expect(fallback.current).toEqual([]);
          expect(fallback.batches).toEqual([]);
          yield* TestClock.adjust(Duration.millis(RECOVERY_INTERVAL_MS));
          const rows = yield* control.listAudit({});
          expect(rows.filter((row) => row.operation === "stop")).toHaveLength(1);
          expect(rows.filter((row) => row.operation === "take-over")).toHaveLength(1);
          expect(rows.filter((row) => row.operation === "audit-recovery")).toHaveLength(1);
        }),
        controlledStore(state),
        fallback,
      );
    },
  );

  it.effect(
    "an outcome the database refuses is in the fallback before the caller hears back",
    () => {
      const recorder = makeRecorder();
      const state = storeControl();
      const fallback = memoryFallbackState();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const caller = yield* signedInCaller("browser_navigate");
          const result = yield* control.guard(
            caller,
            { toolName: "browser_navigate", operation: "navigate", tabId: undefined },
            () =>
              Effect.sync(() => {
                state.fail = true;
                return "navigated";
              }),
          );
          expect(result).toBe("navigated");
          expect(fallbackDrafts(fallback)).toContainEqual(
            expect.objectContaining({ operation: "tool-call", result: "ok" }),
          );
          state.fail = false;
          yield* TestClock.adjust(Duration.millis(RECOVERY_INTERVAL_MS));
          const calls = (yield* control.listAudit({})).filter(
            (row) => row.operation === "tool-call",
          );
          expect(calls).toHaveLength(1);
          expect(calls[0]!.result).toBe("ok");
        }),
        controlledStore(state),
        fallback,
      );
    },
  );

  it.effect(
    "3,000 concurrent refusals are all recorded; nothing is dropped at a queue bound",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const caller = yield* signedInCaller("browser_act");
          const outcomes = yield* Effect.forEach(
            Array.from({ length: 3_000 }),
            () => Effect.result(control.auditRefusal(caller, "browser_act", stoppedByUser())),
            { concurrency: "unbounded" },
          );
          expect(outcomes.every((outcome) => outcome._tag === "Success")).toBe(true);
          const refusals = (yield* control.listAudit({})).filter(
            (row) => row.operation === "tool-call" && row.result === "denied",
          );
          expect(refusals).toHaveLength(1);
          expect(refusals[0]!.count).toBe(3_000);
        }),
      );
    },
  );
});

describe("client-generated refusals stay outside the action budget", () => {
  it.effect("floods of every refusal kind aggregate and never evict earlier actions", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const client = (yield* clientsFor)(outsideScope());
        expect((yield* client.call("browser_open", { url: "https://example.com" })).ok).toBe(true);
        expect(
          (yield* client.call("browser_request_tab", { item: "current", mode: "act" })).ok,
        ).toBe(true);
        const owner = yield* signedInCaller("browser_return_tab");
        const other = yield* signedInCaller(
          "browser_navigate",
          outsideScope("oauth-session-other", "full-access", "Codex"),
        );
        const flood = <A, E>(times: number, attempt: Effect.Effect<A, E>) =>
          Effect.forEach(Array.from({ length: times }), () => Effect.result(attempt), {
            discard: true,
          });
        yield* flood(5_001, control.returnTab(other, WILL_TAB));
        yield* flood(
          5_001,
          control.requestTab(other, { item: "item-missing" as never, mode: "act" }),
        );
        yield* flood(
          600,
          control.guard(
            other,
            { toolName: "browser_navigate", operation: "navigate", tabId: WILL_TAB },
            () => Effect.void,
          ),
        );
        yield* flood(
          600,
          control.outsideCaller(
            {
              clientId: OutsideClientId.make("never-approved"),
              clientName: "Claude Code",
              machine: null,
              readOnly: false,
            },
            ENVIRONMENT_ID,
            "browser_tabs",
          ),
        );
        yield* control.stopAll;
        yield* flood(600, control.outsideCaller(identityOf(other), ENVIRONMENT_ID, "browser_tabs"));
        const rows = yield* control.listAudit({ limit: 500 });
        expect(rows).toContainEqual(
          expect.objectContaining({
            operation: "lend",
            result: "ok",
            principalLabel: "Claude Code",
          }),
        );
        expect(rows).toContainEqual(
          expect.objectContaining({
            operation: "tool-call",
            toolName: "browser_open",
            result: "ok",
          }),
        );
        const counted = (match: Partial<AgentAuditEntry>) =>
          rows
            .filter((row) =>
              Object.entries(match).every(
                ([key, value]) => row[key as keyof AgentAuditEntry] === value,
              ),
            )
            .reduce((total, row) => total + (row.count ?? 1), 0);
        expect(counted({ operation: "return", result: "denied" })).toBe(5_001);
        expect(counted({ operation: "lend", result: "denied", reason: "item_not_found" })).toBe(
          5_001,
        );
        expect(counted({ operation: "tool-call", reason: "not_lent_to_caller" })).toBe(600);
        expect(counted({ operation: "tool-call", reason: "no_grant" })).toBe(600);
        expect(counted({ operation: "tool-call", reason: "stopped_by_user" })).toBe(600);
        expect(rows.filter((row) => row.result === "denied").length).toBeLessThanOrEqual(6);
        expect(owner.principal._tag).toBe("OutsideClient");
      }),
    );
  });

  it.effect(
    "action rows from the last day are never pruned; past the ceiling agents are refused",
    () => {
      const recorder = makeRecorder();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const caller = yield* signedInCaller("browser_navigate");
          const navigate = control.guard(
            caller,
            { toolName: "browser_navigate", operation: "navigate", tabId: undefined },
            () => Effect.void,
          );
          for (let index = 0; index < 4; index += 1) yield* navigate;
          const refused = yield* Effect.result(navigate);
          expect(refused._tag === "Failure" && refused.failure.code).toBe("audit_unavailable");
          expect((yield* control.activity).audit).toMatchObject({ healthy: true });
          const beforeDay = yield* control.listAudit({});
          expect(
            beforeDay.filter((row) => row.operation === "tool-call" && row.result === "ok"),
          ).toHaveLength(4);
          yield* TestClock.adjust(Duration.sum(Duration.days(1), Duration.millis(1)));
          yield* navigate;
          const calls = (yield* control.listAudit({})).filter(
            (row) => row.operation === "tool-call",
          );
          expect(calls.filter((row) => row.result === "ok")).toHaveLength(2);
        }),
        Layer.effect(
          AgentStore,
          makeSqlite(":memory:", {
            actionRows: 2,
            actionProtectedMs: Duration.toMillis(Duration.days(1)),
            actionCeiling: 5,
            readRows: 10,
            refusalRows: 10,
          }),
        ),
      );
    },
  );
});

describe("audit recovery runs only from the internal timer", () => {
  it.effect("no agent call of any kind restores logging; the timer does", () => {
    const recorder = makeRecorder();
    const state = storeControl();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const outside = (yield* clientsFor)(outsideScope());
        const thread = (yield* clientsFor)(threadScope());
        expect((yield* outside.call("browser_tabs", {})).ok).toBe(true);
        const stopped = yield* control.registerIdentity({
          clientId: OutsideClientId.make("agent-stopped"),
          clientName: "Codex",
          machine: "Lewis",
          state: "stopped",
        });
        state.fail = true;
        expect((yield* outside.call("browser_open", { url: "https://example.com" })).code).toBe(
          "audit_unavailable",
        );
        state.fail = false;
        const attempts = [
          outside.call("browser_tabs", {}),
          outside.call("browser_open", { url: "https://example.com" }),
          thread.call("browser_tabs", {}),
          (yield* clientsFor)(
            outsideScope("oauth-session-unknown", "full-access", "Kimi"),
            false,
          ).call("browser_tabs", {}),
          Effect.result(
            control.outsideCaller(
              {
                clientId: stopped.clientId,
                clientName: "Codex",
                machine: "Lewis",
                readOnly: false,
              },
              ENVIRONMENT_ID,
              "browser_tabs",
            ),
          ),
        ];
        const attempting = yield* Effect.forkChild(
          Effect.all(attempts, { concurrency: "unbounded" }),
        );
        yield* TestClock.adjust(Duration.millis(OUTAGE_REFUSAL_FLUSH_MS));
        yield* Fiber.join(attempting);
        expect((yield* control.activity).audit).toMatchObject({ healthy: false });
        expect(
          (yield* control.listAudit({})).some((row) => row.operation === "audit-recovery"),
        ).toBe(false);
        yield* TestClock.adjust(Duration.millis(RECOVERY_INTERVAL_MS));
        expect((yield* control.activity).audit).toMatchObject({ healthy: true });
        expect(
          (yield* control.listAudit({})).filter((row) => row.operation === "audit-recovery"),
        ).toHaveLength(1);
      }),
      controlledStore(state),
    );
  });
});

describe("audit writes never hold up Stop or Take over", () => {
  it.effect(
    "Take over holds the tab and Stop finishes within the deadline while the database hangs",
    () => {
      const recorder = makeRecorder();
      const state = storeControl();
      state.hang = new Set(["take-over", "stop"]);
      const fallback = memoryFallbackState();
      return run(
        recorder,
        Effect.gen(function* () {
          const control = yield* AgentControl;
          const client = (yield* clientsFor)(outsideScope());
          const lent = yield* client.call("browser_request_tab", { item: "current", mode: "act" });
          const { leaseId } = lent.value as { leaseId: AgentLeaseId };
          const takingOver = yield* Effect.forkChild(control.takeOver(leaseId));
          yield* Deferred.await(state.blocked);
          yield* TestClock.adjust(Duration.millis(CONTROL_WRITE_DEADLINE_MS));
          yield* Fiber.join(takingOver);
          expect(Deferred.isDoneUnsafe(state.release)).toBe(false);
          expect(recorder.holdAttempts).toContain(hostKey(MIRROR_THREAD_ID, WILL_TAB));
          const stopping = yield* Effect.forkChild(control.stopLease(leaseId));
          yield* TestClock.adjust(Duration.millis(CONTROL_WRITE_DEADLINE_MS));
          const outcome = yield* Fiber.join(stopping);
          expect(outcome.complete).toBe(true);
          expect(fallbackDrafts(fallback).map((draft) => draft.operation)).toEqual(
            expect.arrayContaining(["take-over", "stop"]),
          );
          yield* Deferred.succeed(state.release, undefined);
          state.hang = new Set();
          yield* TestClock.adjust(Duration.millis(RECOVERY_INTERVAL_MS));
          const rows = yield* control.listAudit({});
          expect(rows.filter((row) => row.operation === "stop")).toHaveLength(1);
          expect(rows.filter((row) => row.operation === "take-over")).toHaveLength(1);
        }),
        controlledStore(state),
        fallback,
      );
    },
  );

  it.effect("a write waiting on a locked database leaves the event loop free", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "slp-audit-worker-" });
      const file = path.join(directory, "agents.sqlite");
      const store = yield* makeSqlite(file);
      const blocker = new NodeSqlite.DatabaseSync(file);
      yield* Effect.addFinalizer(() => Effect.sync(() => blocker.close()));
      blocker.exec("BEGIN IMMEDIATE");
      const write = yield* Effect.forkChild(
        store.writeAudit(
          auditDraftOf({
            key: "worker-key",
            at: 0,
            operation: "stop",
            result: "ok",
            fields: {},
          }),
        ),
      );
      yield* letOthersRun;
      expect(write.pollUnsafe()).toBeUndefined();
      blocker.exec("COMMIT");
      const written = yield* Fiber.join(write);
      expect(written.entry.operation).toBe("stop");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("bounded audit fields", () => {
  const hostile = Schema.String;
  it.prop(
    "every client-derived field in a row is bounded and charset-checked",
    {
      clientId: hostile,
      threadId: hostile,
      environmentId: hostile,
      tabId: hostile,
      clientName: hostile,
      machine: hostile,
      toolName: hostile,
      reason: hostile,
      url: hostile,
    },
    (input) => {
      const principal = {
        _tag: "OutsideClient",
        clientId: input.clientId,
        clientName: input.clientName,
        machine: input.machine,
        mirrorThreadId: input.threadId,
      } as AgentPrincipal;
      const draft = auditDraftOf({
        key: "property-key",
        at: 0,
        operation: "tool-call",
        result: "denied",
        fields: {
          principal,
          environmentId: input.environmentId,
          tabId: input.tabId,
          toolName: input.toolName,
          reason: input.reason,
          url: input.url,
        },
      });
      decodeDraft(draft);
      const serialized = JSON.stringify(draft);
      for (const raw of [input.clientName, input.machine, input.reason, input.url])
        if (raw.length >= 6 && !/^[A-Za-z0-9._:@+ -]+$/.test(raw))
          expect(serialized).not.toContain(raw);
      const origin = originOf(input.url);
      if (origin !== null) expect(new URL(origin).pathname).toBe("/");
    },
  );

  it.effect("an approved client with a hostile id still produces schema-valid rows", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const hostileId = OutsideClientId.make(`client cookie=secret\n${"x".repeat(200)}`);
        yield* control.registerIdentity({
          clientId: hostileId,
          clientName: "Claude Code token=hunter2",
          machine: "hunter2",
          state: "active",
        });
        const caller = yield* control.outsideCaller(
          { clientId: hostileId, clientName: "Claude Code", machine: "hunter2", readOnly: false },
          ENVIRONMENT_ID,
          "browser_evaluate",
        );
        yield* Effect.result(
          control.guard(
            caller,
            { toolName: "browser_evaluate", operation: "evaluate", tabId: undefined },
            () => Effect.fail({ _tag: "hunter2 cookie=secret" }),
          ),
        );
        yield* Effect.result(
          control.auditRefusal(
            caller,
            "browser_made_up",
            browserToolFailure("invalid_request", "cookie=secret"),
          ),
        );
        const rows = yield* control.listAudit({});
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) yield* decodeEntry(row);
        const serialized = JSON.stringify(rows);
        expect(serialized).not.toContain("hunter2");
        expect(serialized).not.toContain("cookie=secret");
        expect(serialized).toContain("upstream_failure");
        expect(rows.every((row) => row.clientId === null || row.clientId.startsWith("h:"))).toBe(
          true,
        );
      }),
    );
  });
});

describe("audit completeness at the toolkit boundary", () => {
  it.effect("a return raced by Stop records the named principal's denied return", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const client = (yield* clientsFor)(outsideScope());
        expect(
          (yield* client.call("browser_request_tab", { item: "current", mode: "act" })).ok,
        ).toBe(true);
        const caller = yield* signedInCaller("browser_return_tab");
        yield* control.stopAll;
        expect(yield* control.returnTab(caller, WILL_TAB)).toBe(false);
        const rows = yield* control.listAudit({});
        expect(rows).toContainEqual(
          expect.objectContaining({
            operation: "return",
            result: "denied",
            reason: "stopped_by_user",
            clientId: caller.principal._tag === "OutsideClient" ? caller.principal.clientId : null,
          }),
        );
      }),
    );
  });

  it.effect("a thread refused for missing preview capability is named in a denied row", () => {
    const recorder = makeRecorder();
    return run(
      recorder,
      Effect.gen(function* () {
        const control = yield* AgentControl;
        const baseScope = threadScope();
        const scope = { ...baseScope, capabilities: new Set(baseScope.capabilities) };
        scope.capabilities.delete("preview");
        const client = (yield* clientsFor)(scope);
        expect((yield* client.call("browser_tabs", {})).code).toBe("browser_unavailable");
        const rows = yield* control.listAudit({});
        expect(rows).toContainEqual(
          expect.objectContaining({
            operation: "tool-call",
            toolName: "browser_tabs",
            result: "denied",
            reason: "browser_unavailable",
          }),
        );
      }),
    );
  });
});
