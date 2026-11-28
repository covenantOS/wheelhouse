import type { MissionWorker, RunState } from "@t3tools/contracts";

import type { MissionFeedView, MissionRunBar } from "../mission/feed/feedSchema";

export const FIXTURE_NOW = Date.parse("2026-11-17T15:00:00.000Z");
const at = (secondsAgo: number) => new Date(FIXTURE_NOW - secondsAgo * 1_000).toISOString();

const COMPANIES = [
  "Acme Towing",
  "Beta Plumbing",
  "Gamma HVAC",
  "Harbor Line Electric",
  "Kincaid Electric",
  "Bayshore Roofing",
  "Sunrise Pools",
  "Palm City Garage Doors",
  "Tidewater Air",
  "Cypress Pest Control",
  "Marlin Plumbing",
  "Osprey Lawn Care",
  "Coastal Locksmith",
  "Heron Tree Service",
  "Seabreeze Cleaning",
  "Manatee Appliance",
  "Egret Painting",
  "Pelican Septic",
  "Gulfside Fence",
  "Keystone Paving",
];

type Plan = readonly [RunState, string | null, "pc" | "lewis", number | null];

const PLAN: ReadonlyArray<Plan> = [
  ["finished", "5 checks passed, 0 failed", "pc", 0.0042],
  ["finished", "5 checks passed, 0 failed", "pc", 0.0038],
  ["finished", "4 checks passed, 0 failed", "pc", 0.0051],
  ["finished", "5 checks passed, 0 failed", "pc", 0.004],
  ["finished", "5 checks passed, 0 failed", "pc", 0.0044],
  ["finished", "3 checks passed, 0 failed", "pc", 0.0036],
  ["finished", "5 checks passed, 0 failed", "pc", 0.0047],
  ["finished", "5 checks passed, 0 failed", "pc", 0.0039],
  ["finished", "4 checks passed, 0 failed", "lewis", 0.0041],
  ["failed", "Page would not load: certificate expired", "pc", 0.0012],
  ["working", "Reading the title and meta description", "pc", 0.0019],
  ["working", "Checking schema.org markup", "pc", 0.0022],
  ["working", "Fetching sitemap.xml", "pc", 0.0011],
  ["working", "Reading the title and meta description", "pc", 0.0008],
  ["working", "Comparing H1 to the title", "lewis", 0.0016],
  ["working", "Checking internal links", "lewis", 0.0014],
  ["rate-limited", "Waiting for the model's rate limit", "lewis", 0.0009],
  ["waiting-on-human", "Needs a sign-in to open the page", "pc", 0.0005],
  ["snoozed", "Waiting its turn", "pc", null],
  ["snoozed", "Waiting its turn", "pc", null],
];

const fixtureWorkers = (): MissionWorker[] =>
  PLAN.map(([state, step, machine, costUsd], index) => ({
    agent: "persona:seo-auditor" as const,
    label: `Row ${String(index + 2)}: ${COMPANIES[index]!}`,
    machine,
    state,
    runId: `fab_a1b2c3d4_r${String(index + 1)}` as MissionWorker["runId"],
    parentRunId: "fab_a1b2c3d4" as MissionWorker["parentRunId"],
    step,
    model: "morph/morph-dsv41flash-1017",
    costUsd,
    usage: [],
    resumesAt: state === "rate-limited" ? new Date(FIXTURE_NOW + 12_000).toISOString() : null,
    thumbnailPath: null,
    pendingAsks: state === "waiting-on-human" ? 1 : 0,
    updatedAt: at(2),
  }));

export const fixtureFeed = (
  workers: ReadonlyArray<MissionWorker> = fixtureWorkers(),
): MissionFeedView => {
  const finished = workers.filter(
    (worker) => worker.state === "finished" || worker.state === "failed",
  ).length;
  const parent: MissionRunBar = {
    runId: "fab_a1b2c3d4" as MissionRunBar["runId"],
    parentRunId: null,
    agent: "persona:seo-auditor",
    machine: "pc",
    title: `Sheet: ${String(finished)} of ${String(workers.length)}`,
    state: "working",
    startedAt: at(94),
    finishedAt: null,
    preludeChanged: false,
    prefixTokens: 5120,
    newTokensPerTurn: 220,
    costUsd: workers.reduce((total, worker) => total + (worker.costUsd ?? 0), 0),
  };
  return {
    snapshot: {
      revision: 7,
      workers: [
        {
          ...workers[0]!,
          label: parent.title,
          runId: parent.runId,
          parentRunId: null,
          state: "working",
          step: null,
          costUsd: parent.costUsd,
        },
        ...workers,
      ],
      goals: [],
      cache: [],
      peersReachable: ["lewis"],
      generatedAt: at(0),
    },
    runs: [
      parent,
      ...workers.map((worker) => ({
        runId: worker.runId!,
        parentRunId: worker.parentRunId,
        agent: worker.agent,
        machine: worker.machine,
        title: worker.label,
        state: worker.state,
        startedAt: at(90),
        finishedAt: worker.state === "finished" || worker.state === "failed" ? at(10) : null,
        preludeChanged: false,
        prefixTokens: 5120,
        newTokensPerTurn: 220,
        costUsd: worker.costUsd,
      })),
    ],
    steps: [],
    receipts: [],
    scheduled: [],
    bench: [],
  } as MissionFeedView;
};
