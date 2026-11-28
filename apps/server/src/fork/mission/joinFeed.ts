import {
  type AgentActivitySnapshot,
  type AgentKey,
  type AgentPrincipal,
  type MissionCacheModel,
  type MissionFeedSnapshot,
  type MissionGoal,
  type MissionWorker,
  type OrchestratorMcpThreadListItem,
  type RunReceipt,
  type RunState,
  type WheelhouseMachine,
  AgentRunId,
} from "@t3tools/contracts";

import type {
  MissionBenchPoint,
  MissionFeedView,
  MissionRunBar,
  MissionScheduled,
  MissionStepView,
} from "./feedSchema.ts";

export interface MissionSourceResult {
  readonly source: string;
  readonly reachable: ReadonlyArray<WheelhouseMachine>;
  readonly workers: ReadonlyArray<MissionWorker>;
  readonly runs: ReadonlyArray<MissionRunBar>;
  readonly steps: ReadonlyArray<MissionStepView>;
  readonly receipts: ReadonlyArray<RunReceipt>;
  readonly scheduled: ReadonlyArray<MissionScheduled>;
  readonly goals: ReadonlyArray<MissionGoal>;
  readonly cache: ReadonlyArray<MissionCacheModel>;
  readonly bench: ReadonlyArray<MissionBenchPoint>;
}

export const emptySource = (source: string): MissionSourceResult => ({
  source,
  reachable: [],
  workers: [],
  runs: [],
  steps: [],
  receipts: [],
  scheduled: [],
  goals: [],
  cache: [],
  bench: [],
});

const MACHINE_ORDER: ReadonlyArray<WheelhouseMachine> = ["pc", "mac", "lewis", "cloud"];
const TERMINAL_STATES: ReadonlySet<RunState> = new Set(["finished", "failed", "stopped"]);
const FEED_HISTORY_MS = 24 * 60 * 60_000;
const STEPS_PER_RUN = 60;

export function machineFromText(text: string | null | undefined): WheelhouseMachine | null {
  if (!text) return null;
  if (/lewis/i.test(text)) return "lewis";
  if (/\bmac\b|macbook|darwin|imac/i.test(text)) return "mac";
  if (/cloud|devin|cursor agent|codex web/i.test(text)) return "cloud";
  if (/\bpc\b|windows|desktop-|\bwin\b/i.test(text)) return "pc";
  return null;
}

export function localMachine(
  configured: string | undefined,
  platform: NodeJS.Platform,
): WheelhouseMachine {
  const named = machineFromText(configured);
  if (named) return named;
  if (platform === "win32") return "pc";
  if (platform === "darwin") return "mac";
  return "lewis";
}

const runIdFor = (prefix: string, raw: string): AgentRunId =>
  AgentRunId.make(`${prefix}:${raw}`.replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, 128));

const principalAgent = (principal: AgentPrincipal): AgentKey =>
  principal._tag === "Thread"
    ? (`thread:${principal.threadId}` as AgentKey)
    : (`client:${principal.clientId}` as AgentKey);

const principalMachine = (principal: AgentPrincipal, fallback: WheelhouseMachine) =>
  principal._tag === "OutsideClient" ? (machineFromText(principal.machine) ?? fallback) : fallback;

const baseWorker = (
  fields: Pick<MissionWorker, "agent" | "label" | "machine" | "state" | "updatedAt"> &
    Partial<MissionWorker>,
): MissionWorker => ({
  runId: null,
  parentRunId: null,
  step: null,
  model: null,
  costUsd: null,
  usage: [],
  resumesAt: null,
  thumbnailPath: null,
  pendingAsks: 0,
  ...fields,
});

export function workersFromActivity(
  activity: AgentActivitySnapshot,
  machine: WheelhouseMachine,
  nowIso: string,
): ReadonlyArray<MissionWorker> {
  const workers: MissionWorker[] = [];
  for (const lease of activity.leases) {
    workers.push(
      baseWorker({
        agent: principalAgent(lease.principal),
        label: lease.display.label,
        machine: principalMachine(lease.principal, machine),
        state: lease.state === "human-control" ? "blocked" : "working",
        step:
          lease.state === "human-control" ? "You took over" : lease.driving ? "Acting" : "Thinking",
        updatedAt: lease.lastAgentInputAt ?? lease.grantedAt,
      }),
    );
  }
  for (const tab of activity.backgroundTabs) {
    workers.push(
      baseWorker({
        agent: `thread:${tab.threadId}` as AgentKey,
        label: tab.display.label,
        machine,
        state: "working",
        step: tab.title,
        updatedAt: nowIso,
      }),
    );
  }
  for (const stopping of activity.stopping ?? []) {
    workers.push(
      baseWorker({
        agent: `thread:${stopping.threadId}` as AgentKey,
        label: stopping.display.label,
        machine,
        state: "stopped",
        step: "Stopping",
        updatedAt: stopping.since,
      }),
    );
  }
  return workers;
}

export function threadState(thread: OrchestratorMcpThreadListItem): RunState | null {
  if (thread.snoozed) return "snoozed";
  if (thread.blockedOnThreadWait) return "blocked";
  switch (thread.status) {
    case "preparing":
    case "queued":
    case "starting":
    case "running":
      return "working";
    case "waiting":
      return "waiting-on-human";
    case "completed":
      return "finished";
    case "failed":
    case "rolled_back":
      return "failed";
    case "interrupted":
    case "cancelled":
      return "stopped";
    default:
      return null;
  }
}

const providerLabel = (providerInstanceId: string) => {
  const id = providerInstanceId.toLowerCase();
  if (id.includes("claude")) return "Claude Code";
  if (id.includes("codex")) return "Codex";
  if (/^pi\b|^pi-/.test(id)) return "pi";
  if (id.includes("opencode")) return "OpenCode";
  if (id.includes("cursor")) return "Cursor";
  if (id.includes("devin")) return "Devin";
  return providerInstanceId.slice(0, 40);
};

export function sourceFromThreads(
  source: string,
  machine: WheelhouseMachine,
  threads: ReadonlyArray<OrchestratorMcpThreadListItem>,
  nowIso: string,
): MissionSourceResult {
  const workers: MissionWorker[] = [];
  const runs: MissionRunBar[] = [];
  const scheduled: MissionScheduled[] = [];
  for (const thread of threads) {
    const state = threadState(thread);
    if (state === null) continue;
    const runId = runIdFor("t3", thread.threadId);
    const parentRunId = thread.parentThreadId ? runIdFor("t3", thread.parentThreadId) : null;
    const updatedAt = thread.settledAt ?? thread.snoozedUntil ?? nowIso;
    const title = thread.title.trim().slice(0, 256) || "Untitled thread";
    workers.push(
      baseWorker({
        agent: `thread:${thread.threadId}` as AgentKey,
        label: providerLabel(thread.providerInstanceId),
        machine,
        state,
        runId,
        parentRunId,
        step: title,
        model: thread.model.slice(0, 128) || null,
        resumesAt: thread.snoozedUntil,
        pendingAsks: state === "waiting-on-human" ? 1 : 0,
        updatedAt,
      }),
    );
    runs.push({
      runId,
      parentRunId,
      agent: `thread:${thread.threadId}` as AgentKey,
      machine,
      title,
      state,
      startedAt: updatedAt,
      finishedAt: TERMINAL_STATES.has(state) ? (thread.settledAt ?? updatedAt) : null,
      preludeChanged: false,
      prefixTokens: null,
      newTokensPerTurn: null,
      costUsd: null,
    });
    if (thread.snoozedUntil)
      scheduled.push({
        id: `snooze:${thread.threadId}`.slice(0, 128),
        title,
        machine,
        at: thread.snoozedUntil,
        kind: "snooze",
      });
  }
  return { ...emptySource(source), reachable: [machine], workers, runs, scheduled };
}

const mergeCache = (models: ReadonlyArray<MissionCacheModel>): MissionCacheModel[] => {
  const byModel = new Map<string, MissionCacheModel>();
  for (const model of models) {
    const prior = byModel.get(model.model);
    byModel.set(
      model.model,
      prior
        ? {
            model: model.model,
            uncachedInputPerMinute: prior.uncachedInputPerMinute + model.uncachedInputPerMinute,
            outputPerMinute: prior.outputPerMinute + model.outputPerMinute,
            limitPerMinute: prior.limitPerMinute ?? model.limitPerMinute,
          }
        : model,
    );
  }
  return [...byModel.values()].toSorted((a, b) => a.model.localeCompare(b.model));
};

const isFresh = (state: RunState, at: string, now: number) =>
  !TERMINAL_STATES.has(state) || now - Date.parse(at) <= FEED_HISTORY_MS;

const workerOrder = (a: MissionWorker, b: MissionWorker) =>
  MACHINE_ORDER.indexOf(a.machine) - MACHINE_ORDER.indexOf(b.machine) ||
  a.label.localeCompare(b.label) ||
  a.agent.localeCompare(b.agent);

/**
 * Sources are listed in priority order: when two report the same agent, the earlier one wins, so
 * a recorded run beats the agent control view of the same thread, which beats a peer's thread list.
 */
export function joinMissionFeed(
  sources: ReadonlyArray<MissionSourceResult>,
  revision: number,
  nowIso: string,
): MissionFeedView {
  const now = Date.parse(nowIso);
  const workers = new Map<string, MissionWorker>();
  const runs = new Map<string, MissionRunBar>();
  const receipts = new Map<string, RunReceipt>();
  const steps: MissionStepView[] = [];
  const stepRuns = new Set<string>();
  const scheduled = new Map<string, MissionScheduled>();
  const goals = new Map<string, MissionGoal>();
  const bench = new Map<string, MissionBenchPoint>();
  const reachable = new Set<WheelhouseMachine>();
  for (const source of sources) {
    for (const machine of source.reachable) reachable.add(machine);
    for (const worker of source.workers) {
      if (!workers.has(worker.agent) && isFresh(worker.state, worker.updatedAt, now))
        workers.set(worker.agent, worker);
    }
    for (const run of source.runs) {
      if (!runs.has(run.runId) && now - Date.parse(run.finishedAt ?? nowIso) <= FEED_HISTORY_MS)
        runs.set(run.runId, run);
    }
    const ownSteps = new Set<string>();
    for (const step of source.steps) {
      if (stepRuns.has(step.runId)) continue;
      ownSteps.add(step.runId);
      steps.push(step);
    }
    for (const runId of ownSteps) stepRuns.add(runId);
    for (const receipt of source.receipts)
      if (!receipts.has(receipt.runId)) receipts.set(receipt.runId, receipt);
    for (const entry of source.scheduled)
      if (!scheduled.has(entry.id) && Date.parse(entry.at) >= now) scheduled.set(entry.id, entry);
    for (const goal of source.goals) if (!goals.has(goal.id)) goals.set(goal.id, goal);
    for (const point of source.bench) {
      const key = `${point.night}|${point.task}`;
      if (!bench.has(key)) bench.set(key, point);
    }
  }
  const keptRuns = new Set(runs.keys());
  const perRun = new Map<string, number>();
  const keptSteps = steps
    .filter((step) => keptRuns.has(step.runId))
    .toSorted((a, b) => a.runId.localeCompare(b.runId) || a.index - b.index)
    .filter((step) => {
      const count = (perRun.get(step.runId) ?? 0) + 1;
      perRun.set(step.runId, count);
      return count <= STEPS_PER_RUN;
    });
  const snapshot: MissionFeedSnapshot = {
    revision,
    workers: [...workers.values()].toSorted(workerOrder),
    goals: [...goals.values()].toSorted((a, b) => a.title.localeCompare(b.title)),
    cache: mergeCache(sources.flatMap((source) => source.cache)),
    peersReachable: MACHINE_ORDER.filter((machine) => reachable.has(machine)),
    generatedAt: nowIso,
  };
  return {
    snapshot,
    runs: [...runs.values()].toSorted(
      (a, b) => a.startedAt.localeCompare(b.startedAt) || a.runId.localeCompare(b.runId),
    ),
    steps: keptSteps,
    receipts: [...receipts.values()].filter((receipt) => keptRuns.has(receipt.runId)),
    scheduled: [...scheduled.values()].toSorted((a, b) => a.at.localeCompare(b.at)),
    bench: [...bench.values()].toSorted(
      (a, b) => a.night.localeCompare(b.night) || a.task.localeCompare(b.task),
    ),
  };
}

/** Content key for change detection: the feed minus its revision and timestamp. */
export function feedContentKey(view: MissionFeedView): string {
  const { revision: _revision, generatedAt: _generatedAt, ...rest } = view.snapshot;
  return JSON.stringify([rest, view.runs, view.steps, view.receipts, view.scheduled, view.bench]);
}
