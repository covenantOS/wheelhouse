import type { MissionWorker, RunState, WheelhouseMachine } from "@t3tools/contracts";

import type { MissionFeedView } from "../mission/feed/feedSchema";

/** Fan-out jobs publish parent and child runs under this id prefix (apps/server/src/fork/fabric/jobs.ts). */
const FANOUT_RUN_PREFIX = "fab_";

export interface FanoutRow {
  readonly runId: string;
  readonly label: string;
  readonly state: RunState;
  readonly step: string | null;
  readonly machine: WheelhouseMachine;
  readonly model: string | null;
  readonly costUsd: number | null;
  readonly resumesAt: string | null;
  readonly pendingAsks: number;
}

export interface FanoutCounts {
  readonly total: number;
  readonly queued: number;
  readonly working: number;
  readonly waiting: number;
  readonly done: number;
  readonly failed: number;
}

export interface FanoutJob {
  readonly runId: string;
  readonly title: string;
  readonly state: RunState;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly counts: FanoutCounts;
  readonly rows: ReadonlyArray<FanoutRow>;
  readonly machines: Readonly<Partial<Record<WheelhouseMachine, number>>>;
  readonly costUsd: number | null;
  readonly prefixTokens: number | null;
  readonly preludeChanged: boolean;
}

const TERMINAL: ReadonlySet<RunState> = new Set(["finished", "failed", "stopped"]);

const isQueued = (row: Pick<FanoutRow, "state" | "resumesAt">) =>
  row.state === "snoozed" && row.resumesAt === null;

export const rowStatus = (
  row: FanoutRow,
): "queued" | "working" | "waiting" | "paused" | "done" | "failed" => {
  if (row.state === "finished") return "done";
  if (row.state === "failed" || row.state === "stopped" || row.state === "blocked") return "failed";
  if (row.state === "waiting-on-human") return "waiting";
  if (row.state === "rate-limited") return "paused";
  if (isQueued(row)) return "queued";
  return "working";
};

export function countRows(rows: ReadonlyArray<FanoutRow>): FanoutCounts {
  const statuses = rows.map(rowStatus);
  const count = (...wanted: ReadonlyArray<ReturnType<typeof rowStatus>>) =>
    statuses.filter((status) => wanted.includes(status)).length;
  return {
    total: rows.length,
    queued: count("queued"),
    working: count("working", "paused"),
    waiting: count("waiting"),
    done: count("done"),
    failed: count("failed"),
  };
}

const rowOf = (worker: MissionWorker): FanoutRow => ({
  runId: worker.runId ?? "",
  label: worker.label,
  state: worker.state,
  step: worker.step,
  machine: worker.machine,
  model: worker.model,
  costUsd: worker.costUsd,
  resumesAt: worker.resumesAt,
  pendingAsks: worker.pendingAsks,
});

/** The fan-out jobs in a mission feed, newest first: each parent run with its children. */
export function groupFanouts(view: MissionFeedView): ReadonlyArray<FanoutJob> {
  const byParent = new Map<string, MissionWorker[]>();
  for (const worker of view.snapshot.workers) {
    if (worker.parentRunId === null || !worker.parentRunId.startsWith(FANOUT_RUN_PREFIX)) continue;
    const list = byParent.get(worker.parentRunId) ?? [];
    list.push(worker);
    byParent.set(worker.parentRunId, list);
  }
  const jobs: FanoutJob[] = [];
  for (const bar of view.runs) {
    if (bar.parentRunId !== null || !bar.runId.startsWith(FANOUT_RUN_PREFIX)) continue;
    const children = byParent.get(bar.runId);
    if (children === undefined || children.length === 0) continue;
    const rows = children
      .map(rowOf)
      .toSorted((left, right) => left.runId.localeCompare(right.runId, "en", { numeric: true }));
    const machines: Partial<Record<WheelhouseMachine, number>> = {};
    for (const row of rows) machines[row.machine] = (machines[row.machine] ?? 0) + 1;
    const costs = rows.map((row) => row.costUsd).filter((cost): cost is number => cost !== null);
    jobs.push({
      runId: bar.runId,
      title: bar.title.includes(":") ? bar.title.slice(0, bar.title.indexOf(":")) : bar.title,
      state: bar.state,
      startedAt: bar.startedAt,
      finishedAt: bar.finishedAt,
      counts: countRows(rows),
      rows,
      machines,
      costUsd: costs.length === 0 ? null : costs.reduce((total, cost) => total + cost, 0),
      prefixTokens: bar.prefixTokens,
      preludeChanged: bar.preludeChanged,
    });
  }
  return jobs.toSorted((left, right) => right.startedAt.localeCompare(left.startedAt));
}

const isActive = (job: FanoutJob) => !TERMINAL.has(job.state);

/** Jobs worth a strip: still running, or finished within the last minute. */
export function stripJobs(jobs: ReadonlyArray<FanoutJob>, nowMs: number): ReadonlyArray<FanoutJob> {
  return jobs.filter((job) => {
    if (isActive(job)) return true;
    const finished = job.finishedAt === null ? Number.NaN : Date.parse(job.finishedAt);
    return Number.isFinite(finished) && nowMs - finished < 60_000;
  });
}

export function resumeText(resumesAt: string | null, nowMs: number): string | null {
  if (resumesAt === null) return null;
  const seconds = Math.max(0, Math.ceil((Date.parse(resumesAt) - nowMs) / 1_000));
  return seconds >= 120
    ? `Resumes in ${String(Math.ceil(seconds / 60))} min`
    : `Resumes in ${String(seconds)} s`;
}

export const costText = (costUsd: number | null): string =>
  costUsd === null ? "" : costUsd < 0.01 ? `$${costUsd.toFixed(4)}` : `$${costUsd.toFixed(2)}`;
