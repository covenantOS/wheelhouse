import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { AgentGrant, OutsideClientId } from "@t3tools/contracts";
import { ThreadId } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { AgentControl } from "./agents/AgentControl.ts";
import { AgentStore, AgentStoreError, makeSqlite } from "./agents/AgentStore.ts";
import {
  AuditFallback,
  AuditFallbackError,
  type FallbackLine,
  makeFile,
  makeMemory,
  memoryFallbackState,
} from "./agents/AuditFallback.ts";
import { auditDraftOf } from "./agents/auditFields.ts";
import {
  CONTROL_WRITE_DEADLINE_MS,
  FALLBACK_WRITE_DEADLINE_MS,
  RECOVERY_INTERVAL_MS,
} from "./agents/auditJournal.ts";
import {
  clientsFor,
  connectFakeDesktop,
  connectFakeHost,
  layerHarness,
  letOthersRun,
  makeRecorder,
  outsideScope,
  type Recorder,
} from "./agents/testkit.ts";

interface DiskState {
  storeFails: boolean;
  fallbackFails: boolean;
  fallbackHangs: boolean;
  skipCleanMarker: boolean;
  beginRunFails: boolean;
}

const diskState = (): DiskState => ({
  storeFails: false,
  fallbackFails: false,
  fallbackHangs: false,
  skipCleanMarker: false,
  beginRunFails: false,
});

const diskHarness = (recorder: Recorder, directory: string, state: DiskState) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const store = Layer.effect(
      AgentStore,
      Effect.map(makeSqlite(path.join(directory, "agents.sqlite")), (base) =>
        AgentStore.of({
          ...base,
          writeAudit: (draft) =>
            state.storeFails
              ? Effect.fail(new AgentStoreError({ cause: new Error("disk full") }))
              : base.writeAudit(draft),
          merge: (lines) =>
            state.storeFails
              ? Effect.fail(new AgentStoreError({ cause: new Error("disk full") }))
              : base.merge(lines),
          beginRun: state.beginRunFails
            ? Effect.fail(new AgentStoreError({ cause: new Error("crashed before the run began") }))
            : base.beginRun,
          markCleanShutdown:
            state.skipCleanMarker || state.storeFails ? Effect.void : base.markCleanShutdown,
        }),
      ),
    );
    const fallback = Layer.effect(
      AuditFallback,
      Effect.map(makeFile(path.join(directory, "fallback")), (base) =>
        AuditFallback.of({
          ...base,
          append: (lines) =>
            state.fallbackHangs
              ? Effect.never
              : state.fallbackFails
                ? Effect.fail(new AuditFallbackError({ cause: new Error("read-only file system") }))
                : base.append(lines),
        }),
      ),
    );
    return layerHarness(recorder, store, fallback);
  });

const settleDisk = letOthersRun;

const tempDirectory = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectoryScoped({ prefix });
  });

describe("a Stop that neither the database nor the fallback could save", () => {
  it.effect(
    "stays in force, is reported as unsaved, and keeps the agent out after a crash and restart until the user resumes it",
    () =>
      Effect.gen(function* () {
        const directory = yield* tempDirectory("slp-grant-crash-");
        const state = diskState();
        const first = makeRecorder();
        const second = makeRecorder();
        let clientId: OutsideClientId | undefined;
        yield* Effect.gen(function* () {
          yield* connectFakeHost(first);
          yield* connectFakeDesktop(first);
          const control = yield* AgentControl;
          const as = yield* clientsFor;
          expect((yield* as(outsideScope()).call("browser_tabs", {})).ok).toBe(true);
          clientId = (yield* control.listGrants)[0]!.clientId;
          state.storeFails = true;
          state.fallbackFails = true;
          state.skipCleanMarker = true;
          const outcome = yield* control.stopAll;
          expect(outcome.saved).toBe(false);
          expect((yield* control.listGrants)[0]!.state).toBe("stopped");
          expect((yield* control.activity).audit).toMatchObject({ unsavedStops: 1 });
          const refused = yield* as(outsideScope()).call("browser_tabs", {});
          expect(refused.ok).toBe(false);
        }).pipe(Effect.provide(yield* diskHarness(first, directory, state)), Effect.scoped);

        state.storeFails = false;
        state.fallbackFails = false;
        state.skipCleanMarker = false;
        yield* Effect.gen(function* () {
          yield* connectFakeHost(second);
          yield* connectFakeDesktop(second);
          const control = yield* AgentControl;
          const as = yield* clientsFor;
          const grant = (yield* control.listGrants).find((entry) => entry.clientId === clientId)!;
          expect(grant.state).toBe("stopped");
          expect(grant.pausedReason).toBe("unexpected-restart");
          const refused = yield* as(outsideScope("oauth-session-2")).call("browser_tabs", {});
          expect(refused.code).toBe("stopped_by_user");
          expect(second.performed).toEqual([]);
          yield* control.resumeGrant(clientId!);
          const resumed = (yield* control.listGrants).find((entry) => entry.clientId === clientId)!;
          expect(resumed.state).toBe("active");
          expect(resumed.pausedReason).toBeUndefined();
          expect((yield* as(outsideScope("oauth-session-3")).call("browser_tabs", {})).ok).toBe(
            true,
          );
        }).pipe(Effect.provide(yield* diskHarness(second, directory, state)), Effect.scoped);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps retrying the save and reports it saved once a disk takes it", () => {
    const recorder = makeRecorder();
    const fallbackState = memoryFallbackState();
    const memory = makeMemory(fallbackState);
    let fallbackFails = true;
    let storeFails = false;
    const fallback = Layer.succeed(
      AuditFallback,
      AuditFallback.of({
        ...memory,
        append: (lines) =>
          fallbackFails
            ? Effect.fail(new AuditFallbackError({ cause: new Error("read-only file system") }))
            : memory.append(lines),
      }),
    );
    return Effect.gen(function* () {
      const base = yield* makeSqlite(":memory:");
      const stored = AgentStore.of({
        ...base,
        writeAudit: (draft) =>
          storeFails
            ? Effect.fail(new AgentStoreError({ cause: new Error("disk full") }))
            : base.writeAudit(draft),
        merge: (lines) =>
          storeFails
            ? Effect.fail(new AgentStoreError({ cause: new Error("disk full") }))
            : base.merge(lines),
      });
      yield* Effect.gen(function* () {
        yield* connectFakeHost(recorder);
        yield* connectFakeDesktop(recorder);
        const control = yield* AgentControl;
        const as = yield* clientsFor;
        yield* as(outsideScope()).call("browser_tabs", {});
        const clientId = (yield* control.listGrants)[0]!.clientId;
        storeFails = true;
        const revoked = yield* control.revokeGrant(clientId);
        expect(revoked.saved).toBe(false);
        expect((yield* control.activity).audit).toMatchObject({ unsavedStops: 1 });
        yield* TestClock.adjust(Duration.millis(RECOVERY_INTERVAL_MS));
        expect((yield* control.activity).audit).toMatchObject({ unsavedStops: 1, healthy: false });
        storeFails = false;
        yield* TestClock.adjust(Duration.millis(RECOVERY_INTERVAL_MS));
        const audit = (yield* control.activity).audit!;
        expect(audit.healthy).toBe(true);
        expect(audit.unsavedStops).toBeUndefined();
        expect((yield* base.loadGrants).map((grant) => grant.state)).toEqual(["revoked"]);
        fallbackFails = false;
      }).pipe(
        Effect.provide(layerHarness(recorder, Layer.succeed(AgentStore, stored), fallback)),
        Effect.scoped,
      );
    }).pipe(Effect.scoped);
  });

  it.effect("an orderly exit lets the grants come back as they were", () =>
    Effect.gen(function* () {
      const directory = yield* tempDirectory("slp-grant-clean-");
      const state = diskState();
      const first = makeRecorder();
      const second = makeRecorder();
      yield* Effect.gen(function* () {
        yield* connectFakeHost(first);
        yield* connectFakeDesktop(first);
        const as = yield* clientsFor;
        expect((yield* as(outsideScope()).call("browser_tabs", {})).ok).toBe(true);
      }).pipe(Effect.provide(yield* diskHarness(first, directory, state)), Effect.scoped);
      yield* Effect.gen(function* () {
        yield* connectFakeHost(second);
        yield* connectFakeDesktop(second);
        const control = yield* AgentControl;
        const as = yield* clientsFor;
        const [grant] = yield* control.listGrants;
        expect(grant!.state).toBe("active");
        expect(grant!.pausedReason).toBeUndefined();
        expect((yield* as(outsideScope("oauth-session-2")).call("browser_tabs", {})).ok).toBe(true);
      }).pipe(Effect.provide(yield* diskHarness(second, directory, state)), Effect.scoped);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "a start after a crash pauses every grant, so a later clean exit cannot revive them",
    () =>
      Effect.gen(function* () {
        const directory = yield* tempDirectory("slp-grant-pause-persist-");
        const state = diskState();
        const recorders = [makeRecorder(), makeRecorder(), makeRecorder()] as const;
        state.skipCleanMarker = true;
        yield* Effect.gen(function* () {
          yield* connectFakeHost(recorders[0]);
          yield* connectFakeDesktop(recorders[0]);
          const as = yield* clientsFor;
          yield* as(outsideScope()).call("browser_tabs", {});
        }).pipe(Effect.provide(yield* diskHarness(recorders[0], directory, state)), Effect.scoped);
        state.skipCleanMarker = false;
        yield* Effect.gen(function* () {
          yield* connectFakeHost(recorders[1]);
          yield* connectFakeDesktop(recorders[1]);
          const control = yield* AgentControl;
          expect((yield* control.listGrants)[0]!.state).toBe("stopped");
        }).pipe(Effect.provide(yield* diskHarness(recorders[1], directory, state)), Effect.scoped);
        yield* Effect.gen(function* () {
          yield* connectFakeHost(recorders[2]);
          yield* connectFakeDesktop(recorders[2]);
          const control = yield* AgentControl;
          const [grant] = yield* control.listGrants;
          expect(grant!.state).toBe("stopped");
          expect(grant!.pausedReason).toBe("unexpected-restart");
        }).pipe(Effect.provide(yield* diskHarness(recorders[2], directory, state)), Effect.scoped);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("a corrupt fallback batch", () => {
  const cleanRunWithGrant = (directory: string, state: DiskState) =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      yield* Effect.gen(function* () {
        yield* connectFakeHost(recorder);
        yield* connectFakeDesktop(recorder);
        const as = yield* clientsFor;
        expect((yield* as(outsideScope()).call("browser_tabs", {})).ok).toBe(true);
      }).pipe(Effect.provide(yield* diskHarness(recorder, directory, state)), Effect.scoped);
    });

  const startAndReadGrant = (directory: string, state: DiskState) =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      return yield* Effect.gen(function* () {
        yield* connectFakeHost(recorder);
        yield* connectFakeDesktop(recorder);
        const control = yield* AgentControl;
        const grant = (yield* control.listGrants)[0]!;
        if (grant.state === "stopped") yield* control.resumeGrant(grant.clientId);
        return grant;
      }).pipe(Effect.provide(yield* diskHarness(recorder, directory, state)), Effect.scoped);
    });

  const plantCorruptRecord = (directory: string) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fallbackDirectory = path.join(directory, "fallback");
      yield* fs.makeDirectory(fallbackDirectory, { recursive: true });
      yield* fs.writeFileString(path.join(fallbackDirectory, "current.jsonl"), "\nnot a record\n");
      return fallbackDirectory;
    });

  it.effect(
    "still pauses every grant after a crash between quarantining the batch and recording the run",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* tempDirectory("slp-grant-corrupt-crash-");
        const state = diskState();
        yield* cleanRunWithGrant(directory, state);
        const fallbackDirectory = yield* plantCorruptRecord(directory);

        state.beginRunFails = true;
        const crashing = makeRecorder();
        yield* Effect.gen(function* () {
          yield* connectFakeHost(crashing);
          yield* connectFakeDesktop(crashing);
        }).pipe(Effect.provide(yield* diskHarness(crashing, directory, state)), Effect.scoped);
        expect(
          (yield* fs.readDirectory(fallbackDirectory)).some((name) => name.startsWith("corrupt-")),
        ).toBe(true);
        state.beginRunFails = false;

        const grant = yield* startAndReadGrant(directory, state);
        expect(grant.state).toBe("stopped");
        expect(grant.pausedReason).toBe("unexpected-restart");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "pauses grants on a start that finds a quarantined file, once, until the user resumes them",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* tempDirectory("slp-grant-quarantine-");
        const state = diskState();
        yield* cleanRunWithGrant(directory, state);
        const fallbackDirectory = yield* plantCorruptRecord(directory);
        yield* fs.writeFileString(
          path.join(fallbackDirectory, "corrupt-batch-0000000000000001-00000001.jsonl"),
          "not a record\n",
        );
        yield* fs.remove(path.join(fallbackDirectory, "current.jsonl"));

        const first = yield* startAndReadGrant(directory, state);
        expect(first.state).toBe("stopped");
        expect(first.pausedReason).toBe("unexpected-restart");
        const second = yield* startAndReadGrant(directory, state);
        expect(second.state).toBe("active");
        expect(second.pausedReason).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("grant revisions", () => {
  it.effect(
    "count up from the stored maximum, so a clock set back cannot let an older active grant beat a newer Stop",
    () =>
      Effect.gen(function* () {
        const directory = yield* tempDirectory("slp-grant-revision-");
        const path = yield* Path.Path;
        const file = path.join(directory, "agents.sqlite");
        const seeded: AgentGrant = {
          clientId: "agent-claude-code-0" as OutsideClientId,
          clientName: "Claude Code",
          machine: "Lewis",
          mirrorThreadId: ThreadId.make("mirror-thread-1"),
          state: "active",
          awaitingApproval: false,
          approvedAt: "2026-01-01T00:00:00.000Z",
          lastUsedAt: null,
        };
        yield* Effect.scoped(
          Effect.gen(function* () {
            const store = yield* makeSqlite(file);
            yield* store.saveGrant(seeded, 5_000_000_000_000_000);
          }),
        );
        const marker = new NodeSqlite.DatabaseSync(file);
        marker.exec(
          "CREATE TABLE IF NOT EXISTS run_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
        );
        marker.exec("INSERT OR REPLACE INTO run_state (key, value) VALUES ('clean_shutdown', '1')");
        marker.close();
        const recorder = makeRecorder();
        const state = diskState();
        yield* Effect.gen(function* () {
          yield* connectFakeHost(recorder);
          yield* connectFakeDesktop(recorder);
          const control = yield* AgentControl;
          expect((yield* control.listGrants)[0]!.state).toBe("active");
          yield* control.stopAll;
        }).pipe(Effect.provide(yield* diskHarness(recorder, directory, state)), Effect.scoped);
        const stored = new NodeSqlite.DatabaseSync(file);
        const row = stored.prepare("SELECT grant_json, revision FROM grants").get() as {
          grant_json: string;
          revision: number;
        };
        stored.close();
        expect((JSON.parse(row.grant_json) as AgentGrant).state).toBe("stopped");
        expect(row.revision).toBeGreaterThan(5_000_000_000_000_000);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("fallback batch replay", () => {
  const refusal = (key: string, count: number): FallbackLine => ({
    _tag: "Refusals",
    key,
    count,
    draft: auditDraftOf({
      key,
      at: 0,
      operation: "tool-call",
      result: "denied",
      fields: { toolName: "browser_open", reason: "no_grant" },
    }),
  });

  it.effect("its dedup keys do not expire while the batch can still be merged again", () =>
    Effect.gen(function* () {
      const store = yield* makeSqlite(":memory:");
      const replayed = refusal("replayed-key", 3);
      yield* store.merge([replayed]);
      yield* TestClock.adjust(Duration.days(40));
      yield* store.merge([refusal("other-key", 1)]);
      yield* store.merge([replayed]);
      const occurrences = (yield* store.listAudit({}))
        .filter((entry) => entry.toolName === "browser_open")
        .map((entry) => entry.count);
      expect(occurrences).toEqual([4]);
      yield* store.pruneMergedKeys;
      yield* store.merge([replayed]);
      const afterPrune = (yield* store.listAudit({}))
        .filter((entry) => entry.toolName === "browser_open")
        .map((entry) => entry.count);
      expect(afterPrune).toEqual([7]);
    }).pipe(Effect.scoped),
  );
});

describe("the fallback never stalls Stop", () => {
  it.effect(
    "a fallback that never answers is abandoned at its deadline and the Stop reports unsaved",
    () => {
      const recorder = makeRecorder();
      const fallbackState = memoryFallbackState();
      let hangs = true;
      const memory = makeMemory(fallbackState);
      const hanging = AuditFallback.of({
        ...memory,
        append: (lines) => (hangs ? Effect.never : memory.append(lines)),
      });
      let failStore = false;
      const store = Layer.effect(
        AgentStore,
        Effect.map(makeSqlite(":memory:"), (base) =>
          AgentStore.of({
            ...base,
            merge: (lines) =>
              failStore
                ? Effect.fail(new AgentStoreError({ cause: new Error("disk full") }))
                : base.merge(lines),
          }),
        ),
      );
      return Effect.gen(function* () {
        yield* connectFakeHost(recorder);
        yield* connectFakeDesktop(recorder);
        const control = yield* AgentControl;
        const as = yield* clientsFor;
        yield* as(outsideScope()).call("browser_tabs", {});
        failStore = true;
        const stopping = yield* Effect.forkChild(control.stopAll);
        yield* settleDisk;
        yield* TestClock.adjust(Duration.millis(CONTROL_WRITE_DEADLINE_MS));
        yield* settleDisk;
        yield* TestClock.adjust(Duration.millis(FALLBACK_WRITE_DEADLINE_MS));
        yield* settleDisk;
        expect(stopping.pollUnsafe()).toBeDefined();
        const outcome = yield* Fiber.join(stopping);
        expect(outcome.saved).toBe(false);
        expect(outcome.complete).toBe(true);
        hangs = false;
        failStore = false;
      }).pipe(
        Effect.provide(layerHarness(recorder, store, Layer.succeed(AuditFallback, hanging))),
        Effect.scoped,
      );
    },
  );
});
