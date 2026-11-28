import {
  AgentKey,
  AgentRunId,
  ProviderInstanceId,
  ThreadId,
  type MissionWorker,
  type OrchestratorMcpThreadListItem,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { foldBenchNight } from "./benchSource.ts";
import type { MissionRunBar } from "./feedSchema.ts";
import {
  emptySource,
  joinMissionFeed,
  localMachine,
  machineFromText,
  sourceFromThreads,
  threadState,
} from "./joinFeed.ts";
import { localThreadListItem } from "./LocalThreadList.ts";
import { makeMissionFeed, type MissionPeerReader } from "./MissionFeed.ts";
import { makeMissionThumbnailRegistry } from "./MissionThumbnailRegistry.ts";
import { cacheRates, makeRunRegistry } from "./MissionRunRegistry.ts";

const NOW = "2026-11-17T12:00:00.000Z";

const thread = (overrides: Partial<OrchestratorMcpThreadListItem>) =>
  ({
    threadId: "t-lewis-1",
    projectId: "p1",
    title: "Overnight digest",
    createdBy: { kind: "user" },
    creationSource: "user",
    status: "running",
    latestRunId: null,
    providerInstanceId: "claudeAgent",
    model: "claude-sonnet-5-5",
    runtimeMode: "full-access",
    interactionMode: "default",
    linkedPullRequest: null,
    settled: false,
    settledAt: null,
    snoozed: false,
    snoozedUntil: null,
    parentThreadId: null,
    relationshipToParent: null,
    ...overrides,
  }) as unknown as OrchestratorMcpThreadListItem;

const worker = (agent: string, overrides: Partial<MissionWorker> = {}): MissionWorker => ({
  agent: agent as AgentKey,
  label: "Kimi",
  machine: "pc",
  state: "working",
  runId: null,
  parentRunId: null,
  step: null,
  model: null,
  costUsd: null,
  usage: [],
  resumesAt: null,
  thumbnailPath: null,
  pendingAsks: 0,
  updatedAt: NOW,
  ...overrides,
});

const bar = (runId: string, overrides: Partial<MissionRunBar> = {}): MissionRunBar => ({
  runId: AgentRunId.make(runId),
  parentRunId: null,
  agent: "persona:ops" as AgentKey,
  machine: "pc",
  title: "Harbor Line quote form",
  state: "working",
  startedAt: "2026-11-17T11:40:00.000Z",
  finishedAt: null,
  preludeChanged: false,
  prefixTokens: 18_000,
  newTokensPerTurn: 900,
  costUsd: 0.04,
  ...overrides,
});

const shell = (overrides: Partial<OrchestrationV2ThreadShell>) =>
  ({
    id: ThreadId.make("t-lewis-1"),
    projectId: "p1",
    title: "Overnight digest",
    createdBy: { kind: "user" },
    creationSource: "user",
    createdAt: DateTime.makeUnsafe(NOW),
    updatedAt: DateTime.makeUnsafe(NOW),
    status: "running",
    modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-5-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    latestRunId: null,
    activityRunStatus: null,
    settledOverride: null,
    settledAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null },
    pinnedAt: null,
    visibleItemCount: 0,
    snoozedAt: null,
    snoozedUntil: null,
    linkedPullRequest: null,
    pinned: false,
    ...overrides,
  }) as unknown as OrchestrationV2ThreadShell;

describe("machines", () => {
  it("reads machines from labels and platforms", () => {
    expect(machineFromText("Lewis workstation")).toBe("lewis");
    expect(machineFromText("Will's MacBook")).toBe("mac");
    expect(machineFromText("DESKTOP-NCPD82S")).toBe("pc");
    expect(machineFromText("Devin cloud")).toBe("cloud");
    expect(machineFromText("something")).toBeNull();
    expect(localMachine(undefined, "win32")).toBe("pc");
    expect(localMachine("mac", "linux")).toBe("mac");
    expect(localMachine(undefined, "linux")).toBe("lewis");
  });
});

describe("threads", () => {
  it("maps T3 thread status to worker states", () => {
    expect(threadState(thread({ status: "running" }))).toBe("working");
    expect(threadState(thread({ status: "waiting" }))).toBe("waiting-on-human");
    expect(threadState(thread({ status: "completed" }))).toBe("finished");
    expect(threadState(thread({ status: "failed" }))).toBe("failed");
    expect(threadState(thread({ status: "cancelled" }))).toBe("stopped");
    expect(threadState(thread({ status: "idle" }))).toBeNull();
    expect(threadState(thread({ status: "idle", snoozed: true }))).toBe("snoozed");
    expect(threadState(thread({ blockedOnThreadWait: true }))).toBe("blocked");
  });

  it("turns a peer's threads into workers, runs and wake times", () => {
    const result = sourceFromThreads(
      "peer:lewis",
      "lewis",
      [
        thread({}),
        thread({
          threadId: ThreadId.make("t-lewis-2"),
          status: "idle",
          snoozed: true,
          snoozedUntil: "2026-11-17T14:30:00.000Z",
        }),
        thread({ threadId: ThreadId.make("t-lewis-3"), status: "idle" }),
      ] as never,
      NOW,
    );
    expect(result.workers.map((entry) => [entry.agent, entry.state, entry.machine])).toEqual([
      ["thread:t-lewis-1", "working", "lewis"],
      ["thread:t-lewis-2", "snoozed", "lewis"],
    ]);
    expect(result.workers[0]?.label).toBe("Claude Code");
    expect(result.scheduled).toEqual([
      expect.objectContaining({ kind: "snooze", at: "2026-11-17T14:30:00.000Z" }),
    ]);
  });
});

describe("local threads", () => {
  it("includes running and waiting rows with model, runtime and pin state", () => {
    const running = localThreadListItem(
      shell({
        title: "Ship current release",
        modelSelection: {
          instanceId: ProviderInstanceId.make("morph"),
          model: "morph/morph-kimik31",
        },
        pinnedAt: DateTime.makeUnsafe(NOW),
      }),
      Date.parse(NOW),
    );
    const waiting = localThreadListItem(
      shell({
        id: ThreadId.make("t-lewis-2"),
        title: "Needs review",
        status: "waiting",
        updatedAt: DateTime.makeUnsafe("2026-11-17T12:01:00.000Z"),
        lineage: {
          parentThreadId: ThreadId.make("t-parent"),
          relationshipToParent: "subagent",
          rootThreadId: ThreadId.make("t-parent"),
        },
      }),
      Date.parse(NOW),
    );
    expect(running).toMatchObject({
      threadId: "t-lewis-1",
      model: "morph/morph-kimik31",
      runtimeMode: "full-access",
      pinned: true,
      status: "running",
    });
    expect(waiting).toMatchObject({
      status: "waiting",
      parentThreadId: "t-parent",
      relationshipToParent: "subagent",
    });
  });
});

describe("join", () => {
  it("lets the earlier source win, prunes old finished work and keeps future schedules", () => {
    const view = joinMissionFeed(
      [
        {
          ...emptySource("runs"),
          workers: [worker("thread:a", { state: "waiting-on-human", pendingAsks: 2 })],
          runs: [bar("run-a")],
        },
        {
          ...emptySource("agent-control"),
          reachable: ["pc"],
          workers: [
            worker("thread:a", { state: "working" }),
            worker("thread:old", { state: "finished", updatedAt: "2026-11-15T12:00:00.000Z" }),
          ],
          scheduled: [
            {
              id: "past",
              title: "Past",
              machine: "pc",
              at: "2026-11-17T11:00:00.000Z",
              kind: "scheduled",
            },
            {
              id: "next",
              title: "Next",
              machine: "pc",
              at: "2026-11-17T13:00:00.000Z",
              kind: "goal",
            },
          ],
        },
      ],
      3,
      NOW,
    );
    expect(view.snapshot.workers).toHaveLength(1);
    expect(view.snapshot.workers[0]).toMatchObject({ state: "waiting-on-human", pendingAsks: 2 });
    expect(view.scheduled.map((entry) => entry.id)).toEqual(["next"]);
    expect(view.snapshot.peersReachable).toEqual(["pc"]);
    expect(view.snapshot.revision).toBe(3);
  });

  it("measures uncached tokens per minute against each model's limit", () => {
    const at = Date.parse(NOW);
    const rates = cacheRates(
      [
        {
          model: "deepseek-v4.1-flash",
          inputTokens: 20_000,
          cachedInputTokens: 19_456,
          outputTokens: 300,
          at,
        },
        {
          model: "deepseek-v4.1-flash",
          inputTokens: 21_000,
          cachedInputTokens: 19_968,
          outputTokens: 200,
          at,
        },
        {
          model: "kimi-k3.1",
          inputTokens: 9_000,
          cachedInputTokens: 0,
          outputTokens: 10,
          at: at - 70_000,
        },
      ],
      at,
    );
    expect(rates).toEqual([
      {
        model: "deepseek-v4.1-flash",
        uncachedInputPerMinute: 1_576,
        outputPerMinute: 500,
        limitPerMinute: 400_000,
      },
    ]);
  });

  it("folds a bench night per task", () => {
    expect(
      foldBenchNight("2026-11-16", [
        JSON.stringify({ task: "quote-form", pass: true, wallMs: 4_000, cacheHit: 0.9 }),
        JSON.stringify({ task: "quote-form", pass: false, wallMs: 6_000, cacheHit: 0.8 }),
        "{torn",
      ]),
    ).toEqual([
      {
        night: "2026-11-16",
        task: "quote-form",
        passed: 1,
        total: 2,
        wallMs: 6_000,
        cacheHit: expect.closeTo(0.85),
      },
    ]);
  });
});

describe("feed", () => {
  it.effect("joins local thread rows and publishes thumbnails until their TTL expires", () =>
    Effect.gen(function* () {
      const registry = yield* makeRunRegistry;
      const thumbnails = yield* makeMissionThumbnailRegistry;
      const agent = AgentKey.make("thread:t-lewis-1");
      yield* thumbnails.put(agent, "data:image/png;base64,iVBORw0KGgo=");
      const local = localThreadListItem(shell({}), Date.parse(NOW));
      const feed = yield* makeMissionFeed({
        machine: "lewis",
        registry,
        activity: Effect.succeed(null),
        peers: { read: () => Effect.succeed([]) },
        bench: Effect.succeed([]),
        localThreads: { list: () => Effect.succeed(local === null ? [] : [local]) },
        thumbnails,
      });
      const first = yield* feed.refresh;
      expect(first.snapshot.workers).toHaveLength(1);
      expect(first.snapshot.workers[0]).toMatchObject({
        state: "working",
        thumbnailPath: `/api/slp-browser/mission/thumb/${encodeURIComponent(agent)}`,
      });
      expect(yield* thumbnails.get(agent)).toBe("data:image/png;base64,iVBORw0KGgo=");
      yield* TestClock.adjust(10_001);
      expect(yield* thumbnails.get(agent)).toBeNull();
      expect(yield* thumbnails.path(agent)).toBeNull();
    }),
  );

  it.effect("joins local runs and a fake peer, and bumps the revision only on change", () =>
    Effect.gen(function* () {
      const registry = yield* makeRunRegistry;
      const peerThreads = [thread({ status: "waiting", title: "Merge needs your OK" })];
      const peers: MissionPeerReader = {
        read: (iso) =>
          Effect.sync(() => [sourceFromThreads("peer:lewis", "lewis", peerThreads, iso)]),
      };
      const feed = yield* makeMissionFeed({
        machine: "pc",
        registry,
        activity: Effect.succeed(null),
        peers,
        bench: Effect.succeed([]),
      });
      yield* registry.publish({
        worker: worker("persona:ops", {
          runId: AgentRunId.make("run-1"),
          step: "Filling the quote form",
        }),
        bar: bar("run-1"),
        steps: [],
        receipt: null,
      });
      const received = yield* feed.changes.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      const first = yield* feed.refresh;
      expect(first.snapshot.workers.map((entry) => [entry.machine, entry.state])).toEqual([
        ["pc", "working"],
        ["lewis", "waiting-on-human"],
      ]);
      expect(first.snapshot.peersReachable).toEqual(["pc", "lewis"]);
      const same = yield* feed.refresh;
      expect(same.snapshot.revision).toBe(first.snapshot.revision);
      yield* registry.publish({
        worker: worker("persona:ops", { state: "finished", runId: AgentRunId.make("run-1") }),
        bar: bar("run-1", { state: "finished", finishedAt: "1970-01-01T00:00:01.000Z" }),
        steps: [],
        receipt: null,
      });
      const changed = yield* feed.refresh;
      expect(changed.snapshot.revision).toBe(first.snapshot.revision + 1);
      expect(changed.snapshot.workers.map((entry) => entry.state)).toEqual([
        "finished",
        "waiting-on-human",
      ]);
      const emitted = yield* Fiber.join(received);
      expect(emitted.length).toBe(2);
    }),
  );
});
