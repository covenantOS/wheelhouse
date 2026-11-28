import {
  type AgentKey,
  AgentRunId,
  GoalId,
  ProviderInstanceId,
  type MissionWorker,
  type ModelUsage,
  type RunReceipt,
  type RunState,
  type WheelhouseMachine,
  cacheCeilingHitRate,
} from "@t3tools/contracts";

import type {
  MissionBenchPoint,
  MissionFeedView,
  MissionRunBar,
  MissionScheduled,
  MissionStepView,
} from "./feedSchema";

interface Seed {
  readonly label: string;
  readonly model: string;
  readonly machine: WheelhouseMachine;
  readonly state: RunState;
  readonly task: string;
  readonly step: string;
  readonly parent?: number;
  readonly resumesInMs?: number;
  readonly asks?: number;
  readonly prefix?: number;
  readonly perTurn?: number;
  readonly preludeChanged?: boolean;
}

const ROSTER: ReadonlyArray<Seed> = [
  {
    label: "Claude Code",
    model: "Opus 5.5",
    machine: "pc",
    state: "working",
    task: "Harbor Line quote form",
    step: "Typing the job address",
    prefix: 182_000,
    perTurn: 1_100,
  },
  {
    label: "Codex",
    model: "gpt-6.1",
    machine: "pc",
    state: "waiting-on-human",
    task: "Gulfside ad budget",
    step: "Raise the daily budget to $80?",
    asks: 1,
    prefix: 42_000,
    perTurn: 2_000,
  },
  {
    label: "Kimi",
    model: "K3.1",
    machine: "pc",
    state: "working",
    task: "GSP-0088 monthly report",
    step: "Reading Search Console",
    prefix: 24_000,
    perTurn: 1_400,
  },
  {
    label: "DeepSeek",
    model: "V4.1 Flash",
    machine: "pc",
    state: "finished",
    task: "Review replies, 12 drafted",
    step: "Done",
    prefix: 96_000,
    perTurn: 900,
  },
  {
    label: "DeepSeek",
    model: "V4.1 Flash",
    machine: "pc",
    state: "working",
    task: "Citations audit",
    step: "Checking Yelp listing",
    parent: 3,
    prefix: 96_000,
    perTurn: 700,
  },
  {
    label: "MiniMax",
    model: "M3.1 Flash",
    machine: "pc",
    state: "failed",
    task: "Search export",
    step: "Sign-in expired",
    prefix: 8_000,
    perTurn: 3_000,
    preludeChanged: true,
  },
  {
    label: "Sonnet",
    model: "Sonnet 5.5",
    machine: "mac",
    state: "snoozed",
    task: "Sunday run sheet",
    step: "Wakes for the 2:30 check",
    resumesInMs: 2.5 * 3_600_000,
  },
  {
    label: "Claude Code",
    model: "Sonnet 5.5",
    machine: "lewis",
    state: "working",
    task: "Overnight digest",
    step: "Summarizing 41 threads",
    prefix: 140_000,
    perTurn: 1_200,
  },
  {
    label: "Kimi",
    model: "K3.1",
    machine: "lewis",
    state: "rate-limited",
    task: "Site manual, Gulfside",
    step: "Retry-After 42 s",
    resumesInMs: 42_000,
    prefix: 30_000,
    perTurn: 2_400,
  },
  {
    label: "Codex",
    model: "gpt-6.1",
    machine: "lewis",
    state: "stopped",
    task: "Flow export",
    step: "Stopped by you",
  },
  {
    label: "Devin",
    model: "SWE-2",
    machine: "cloud",
    state: "working",
    task: "Flow bridge v2 branch",
    step: "Running tests",
    prefix: 60_000,
    perTurn: 4_000,
  },
  {
    label: "Codex",
    model: "gpt-6.1 cloud",
    machine: "cloud",
    state: "waiting-on-human",
    task: "Merge needs your OK",
    step: "PR 214 is green",
    asks: 2,
  },
  {
    label: "Devin",
    model: "SWE-2",
    machine: "cloud",
    state: "working",
    task: "Bench run 14 of 15",
    step: "Replaying quote form",
    prefix: 60_000,
    perTurn: 3_100,
  },
  {
    label: "pi",
    model: "DeepSeek V4.1",
    machine: "mac",
    state: "blocked",
    task: "Kincaid invoices",
    step: "Waiting for the QuickBooks tab",
    prefix: 20_000,
    perTurn: 800,
  },
];

const EXTRA_TASKS = [
  "Towbook dispatch sync",
  "Kincaid Electric GBP posts",
  "Harbor Line call notes",
  "Gulfside landing page copy",
  "Lead form test, Riverside",
  "Weekly report, Bayshore",
  "Keystone site manual",
  "Review replies, Coastal Air",
  "Ranking scan, 12 keywords",
  "CallRail tagging",
];
const EXTRA_MODELS: ReadonlyArray<readonly [string, string]> = [
  ["DeepSeek", "V4.1 Flash"],
  ["Kimi", "K3.1"],
  ["Claude Code", "Sonnet 5.5"],
  ["Codex", "gpt-6.1"],
  ["MiniMax", "M3.1 Flash"],
];
const EXTRA_STATES: ReadonlyArray<RunState> = [
  "working",
  "working",
  "working",
  "waiting-on-human",
  "snoozed",
  "rate-limited",
  "finished",
  "failed",
];
const EXTRA_MACHINES: ReadonlyArray<WheelhouseMachine> = [
  "pc",
  "lewis",
  "lewis",
  "cloud",
  "pc",
  "mac",
];

const STEP_TITLES = [
  "Open the site",
  "Read the page map",
  "Find the form",
  "Fill the contact fields",
  "Check the preview",
  "Submit",
  "Verify the confirmation",
  "Write the receipt",
];

const iso = (ms: number) => new Date(ms).toISOString();

function seedsFor(count: number): Seed[] {
  const seeds = ROSTER.slice(0, Math.min(count, ROSTER.length)).map((seed) => ({ ...seed }));
  for (let index = seeds.length; index < count; index += 1) {
    const extra = index - ROSTER.length;
    const [label, model] = EXTRA_MODELS[extra % EXTRA_MODELS.length]!;
    const state = EXTRA_STATES[extra % EXTRA_STATES.length]!;
    seeds.push({
      label,
      model,
      machine: EXTRA_MACHINES[extra % EXTRA_MACHINES.length]!,
      state,
      task: EXTRA_TASKS[extra % EXTRA_TASKS.length]!,
      step:
        state === "waiting-on-human"
          ? "Send this reply?"
          : STEP_TITLES[extra % STEP_TITLES.length]!,
      ...(state === "waiting-on-human" ? { asks: 1 } : {}),
      ...(state === "snoozed" ? { resumesInMs: (1 + (extra % 5)) * 3_600_000 } : {}),
      ...(state === "rate-limited" ? { resumesInMs: 20_000 + extra * 7_000 } : {}),
      prefix: 12_000 + ((extra * 9_731) % 150_000),
      perTurn: 600 + ((extra * 377) % 2_400),
      ...(extra % 9 === 4 ? { parent: Math.max(0, index - 1) } : {}),
    });
  }
  return seeds;
}

function usageFor(seed: Seed, index: number): ModelUsage[] {
  if (seed.prefix === undefined || seed.perTurn === undefined) return [];
  const ceiling = cacheCeilingHitRate(seed.prefix, seed.perTurn);
  const calls = 6 + (index % 11);
  const inputTokens = (seed.prefix + seed.perTurn) * calls;
  const shortfall = seed.preludeChanged ? 0.4 : index % 5 === 2 ? 0.09 : 0.004;
  const cachedInputTokens = Math.round(inputTokens * Math.max(0, ceiling - shortfall));
  return [
    {
      providerInstanceId: ProviderInstanceId.make(seed.label.toLowerCase().replace(/\s+/g, "")),
      model: `${seed.label} ${seed.model}`,
      inputTokens,
      cachedInputTokens,
      outputTokens: 300 * calls,
      calls,
      ceilingHitRate: ceiling,
    },
  ];
}

function stepsFor(
  runId: AgentRunId,
  state: RunState,
  startedAt: number,
  index: number,
): MissionStepView[] {
  const total = state === "finished" ? STEP_TITLES.length : 3 + (index % 5);
  return Array.from({ length: total }, (_, stepIndex) => {
    const last = stepIndex === total - 1;
    const status =
      !last || state === "finished"
        ? "done"
        : state === "failed"
          ? "failed"
          : state === "working"
            ? "running"
            : "pending";
    return {
      runId,
      index: stepIndex,
      title: STEP_TITLES[stepIndex % STEP_TITLES.length]!,
      at: iso(startedAt + stepIndex * 47_000),
      status,
      beforeThumbnail: `demo:${(index * 47 + stepIndex * 13) % 360}:${stepIndex}`,
      afterThumbnail: `demo:${(index * 47 + stepIndex * 13 + 20) % 360}:${stepIndex + 1}`,
    } satisfies MissionStepView;
  });
}

function receiptFor(runId: AgentRunId, usage: ModelUsage[], durationMs: number): RunReceipt {
  return {
    runId,
    writes: [
      {
        stepId: `${runId}-w1` as RunReceipt["writes"][number]["stepId"],
        risk: "input",
        reversibility: "reversible",
        summary: "Posted 12 review replies on Google Business Profile",
        before: null,
        after: null,
        undoable: true,
      },
      {
        stepId: `${runId}-w2` as RunReceipt["writes"][number]["stepId"],
        risk: "submit",
        reversibility: "compensable",
        summary: "Marked the reviews answered in Flow",
        before: null,
        after: null,
        undoable: false,
      },
    ],
    screenshots: [],
    links: [],
    verification: { passed: 7, failed: 0, unchecked: 1 },
    usage,
    durationMs,
    manualCorrections: [],
    canMakeReplay: true,
    canMakeSop: true,
  } as unknown as RunReceipt;
}

function benchHistory(now: number): MissionBenchPoint[] {
  const tasks = [
    "quote-form",
    "gbp-reply",
    "flow-task",
    "callrail-tag",
    "ranking-scan",
    "lead-audit",
  ];
  const points: MissionBenchPoint[] = [];
  for (let night = 29; night >= 0; night -= 1) {
    const date = iso(now - night * 86_400_000).slice(0, 10);
    for (const [taskIndex, task] of tasks.entries()) {
      const wobble = (night * 7 + taskIndex * 3) % 10;
      const total = 3;
      const passed = wobble === 0 && night % 4 === 1 ? 1 : wobble === 0 ? 2 : 3;
      points.push({
        night: date,
        task,
        passed,
        total,
        wallMs: 4_000 + taskIndex * 1_700 + wobble * 230 - Math.min(night, 20) * 30,
        cacheHit: Math.min(0.99, 0.78 + taskIndex * 0.02 + (30 - night) * 0.004),
      });
    }
  }
  return points;
}

export interface DemoFeedOptions {
  readonly now: number;
  readonly count?: number;
}

export function demoFeed({ now, count = ROSTER.length }: DemoFeedOptions): MissionFeedView {
  const seeds = seedsFor(count);
  const workers: MissionWorker[] = [];
  const runs: MissionRunBar[] = [];
  const steps: MissionStepView[] = [];
  const receipts: RunReceipt[] = [];
  for (const [index, seed] of seeds.entries()) {
    const runId = AgentRunId.make(`run-${index + 1}`);
    const parentRunId =
      seed.parent === undefined ? null : AgentRunId.make(`run-${seed.parent + 1}`);
    const startedAt = now - (8 + ((index * 37) % 200)) * 60_000;
    const finished =
      seed.state === "finished" || seed.state === "failed" || seed.state === "stopped";
    const finishedAt = finished ? now - ((index % 4) + 1) * 60_000 : null;
    const usage = usageFor(seed, index);
    const costUsd = usage.length
      ? Math.round(usage[0]!.inputTokens * 0.000_000_28 * 1000) / 1000 + 0.01 * (index % 7)
      : null;
    const agent =
      `persona:${seed.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${index + 1}` as AgentKey;
    workers.push({
      agent,
      label: seed.label,
      machine: seed.machine,
      state: seed.state,
      runId,
      parentRunId,
      step: seed.step,
      model: seed.model,
      costUsd,
      usage,
      resumesAt: seed.resumesInMs === undefined ? null : iso(now + seed.resumesInMs),
      thumbnailPath: seed.state === "stopped" ? null : `demo:${(index * 47) % 360}:${index % 4}`,
      pendingAsks: seed.asks ?? 0,
      updatedAt: iso(finishedAt ?? now - 30_000),
    });
    runs.push({
      runId,
      parentRunId,
      agent,
      machine: seed.machine,
      title: seed.task,
      state: seed.state,
      startedAt: iso(startedAt),
      finishedAt: finishedAt === null ? null : iso(finishedAt),
      preludeChanged: seed.preludeChanged ?? false,
      prefixTokens: seed.prefix ?? null,
      newTokensPerTurn: seed.perTurn ?? null,
      costUsd,
    });
    steps.push(...stepsFor(runId, seed.state, startedAt, index));
    if (seed.state === "finished")
      receipts.push(receiptFor(runId, usage, (finishedAt ?? now) - startedAt));
  }
  for (let hour = 3; hour < 22; hour += 3) {
    const machine = (["pc", "lewis", "cloud", "mac"] as const)[hour % 4]!;
    const runId = AgentRunId.make(`past-${hour}`);
    const startedAt = now - hour * 3_600_000;
    runs.push({
      runId,
      parentRunId: null,
      agent: "bot" as AgentKey,
      machine,
      title: [
        "Overnight digest",
        "Inbox sweep",
        "Rank scan",
        "Bench nightly",
        "Lead audit",
        "Review replies",
        "Flow cleanup",
      ][hour % 7]!,
      state: hour % 9 === 0 ? "failed" : "finished",
      startedAt: iso(startedAt),
      finishedAt: iso(startedAt + (20 + hour * 3) * 60_000),
      preludeChanged: false,
      prefixTokens: 80_000,
      newTokensPerTurn: 1_000,
      costUsd: 0.12 + hour * 0.01,
    });
  }
  const scheduled: MissionScheduled[] = [
    {
      id: "s1",
      title: "Inbox sweep",
      machine: "lewis",
      at: iso(now + 40 * 60_000),
      kind: "scheduled",
    },
    {
      id: "s2",
      title: "Gulfside ranking goal check",
      machine: "lewis",
      at: iso(now + 2 * 3_600_000),
      kind: "goal",
    },
    {
      id: "s3",
      title: "Sunday run sheet",
      machine: "mac",
      at: iso(now + 2.5 * 3_600_000),
      kind: "snooze",
    },
    {
      id: "s4",
      title: "Bench nightly",
      machine: "cloud",
      at: iso(now + 4.2 * 3_600_000),
      kind: "scheduled",
    },
  ];
  return {
    snapshot: {
      revision: 1,
      workers,
      goals: [
        {
          id: GoalId.make("g1"),
          title: "Gulfside in the top 3 for 'ac repair tampa'",
          done: 7,
          total: 10,
          nextCheckAt: iso(now + 2 * 3_600_000),
        },
        {
          id: GoalId.make("g2"),
          title: "Every Kincaid review answered within a day",
          done: 41,
          total: 44,
          nextCheckAt: iso(now + 50 * 60_000),
        },
        {
          id: GoalId.make("g3"),
          title: "Harbor Line lead form tested weekly",
          done: 3,
          total: 4,
          nextCheckAt: iso(now + 26 * 3_600_000),
        },
        {
          id: GoalId.make("g4"),
          title: "Bench pass rate above 95%",
          done: 17,
          total: 18,
          nextCheckAt: null,
        },
      ],
      cache: [
        {
          model: "DeepSeek V4.1 Flash",
          uncachedInputPerMinute: 61_400,
          limitPerMinute: 400_000,
          outputPerMinute: 9_800,
        },
        {
          model: "Kimi K3.1",
          uncachedInputPerMinute: 19_900,
          limitPerMinute: 24_290,
          outputPerMinute: 2_300,
        },
        {
          model: "Claude Opus 5.5",
          uncachedInputPerMinute: 8_100,
          limitPerMinute: null,
          outputPerMinute: 1_700,
        },
      ],
      peersReachable: ["pc", "mac", "lewis", "cloud"],
      generatedAt: iso(now),
    },
    runs: runs.toSorted((a, b) => a.startedAt.localeCompare(b.startedAt)),
    steps,
    receipts,
    scheduled,
    bench: benchHistory(now),
  };
}
