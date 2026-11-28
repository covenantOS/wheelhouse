import {
  cacheCeilingHitRate,
  type MissionWorker,
  type ModelUsage,
  type RunState,
  type WheelhouseMachine,
} from "@t3tools/contracts";

import type { MissionFeedView, MissionRunBar } from "./feedSchema";

export const MACHINES: ReadonlyArray<WheelhouseMachine> = ["pc", "mac", "lewis", "cloud"];

export const MACHINE_LABEL: Record<WheelhouseMachine, string> = {
  pc: "PC",
  mac: "Mac",
  lewis: "Lewis",
  cloud: "Cloud",
};

const STATE_ORDER: ReadonlyArray<RunState> = [
  "waiting-on-human",
  "failed",
  "blocked",
  "working",
  "rate-limited",
  "snoozed",
  "finished",
  "stopped",
];

export const FINISHED_LEAVES_MS = 10 * 60_000;

export type StateTone = "carbon" | "canary" | "red" | "green" | "graphite";

export const STATE_TONE: Record<RunState, StateTone> = {
  working: "carbon",
  "waiting-on-human": "canary",
  snoozed: "graphite",
  "rate-limited": "graphite",
  blocked: "graphite",
  finished: "green",
  failed: "red",
  stopped: "graphite",
};

export function formatClock(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}

export function formatAgo(iso: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(iso));
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} h ago`;
  return `${Math.floor(ms / 86_400_000)} d ago`;
}

export function formatIn(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 60_000) return "now";
  if (ms < 3_600_000) return `in ${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) {
    const hours = Math.floor(ms / 3_600_000);
    const minutes = Math.round((ms % 3_600_000) / 60_000);
    return minutes ? `in ${hours} h ${minutes} min` : `in ${hours} h`;
  }
  return formatClock(iso);
}

export function formatCost(usd: number | null): string {
  if (usd === null) return "";
  if (usd < 0.01) return usd === 0 ? "$0" : "<$0.01";
  return `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(0)}`;
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 10_000) return `${Math.round(tokens / 1000)}k`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

export function formatPercent(value: number | null, digits = 0): string {
  return value === null ? "" : `${(value * 100).toFixed(digits)}%`;
}

export function stateLabel(
  worker: Pick<MissionWorker, "state" | "resumesAt">,
  now: number,
): string {
  switch (worker.state) {
    case "working":
      return "Working";
    case "waiting-on-human":
      return "Waiting on you";
    case "snoozed":
      return worker.resumesAt ? `Snoozed until ${formatClock(worker.resumesAt)}` : "Snoozed";
    case "rate-limited":
      return worker.resumesAt
        ? `Rate limited, back in ${formatCountdown(Date.parse(worker.resumesAt) - now)}`
        : "Rate limited";
    case "blocked":
      return "Blocked";
    case "finished":
      return "Finished";
    case "failed":
      return "Failed";
    case "stopped":
      return "Stopped";
  }
}

export function measuredHitRate(usage: ReadonlyArray<ModelUsage>): number | null {
  let input = 0;
  let cached = 0;
  for (const entry of usage) {
    input += entry.inputTokens;
    cached += entry.cachedInputTokens;
  }
  return input === 0 ? null : cached / input;
}

export function usageCeiling(usage: ReadonlyArray<ModelUsage>): number | null {
  const ceilings = usage.flatMap((entry) =>
    entry.ceilingHitRate === null ? [] : [entry.ceilingHitRate],
  );
  return ceilings.length ? Math.min(...ceilings) : null;
}

export function runCeiling(
  run: Pick<MissionRunBar, "prefixTokens" | "newTokensPerTurn">,
): number | null {
  if (run.prefixTokens === null || run.newTokensPerTurn === null) return null;
  return cacheCeilingHitRate(run.prefixTokens, run.newTokensPerTurn);
}

const CACHE_TOLERANCE = 0.02;

export type CacheVerdict = "at-ceiling" | "below-ceiling" | "prelude-changed" | "unknown";

export function cacheVerdict(
  measured: number | null,
  ceiling: number | null,
  preludeChanged: boolean,
): CacheVerdict {
  if (preludeChanged) return "prelude-changed";
  if (measured === null || ceiling === null) return "unknown";
  return measured + CACHE_TOLERANCE >= ceiling ? "at-ceiling" : "below-ceiling";
}

export interface MissionCounts {
  readonly waiting: number;
  readonly working: number;
  readonly paused: number;
  readonly failed: number;
  readonly asks: number;
}

export function countWorkers(workers: ReadonlyArray<MissionWorker>): MissionCounts {
  let waiting = 0;
  let working = 0;
  let paused = 0;
  let failed = 0;
  let asks = 0;
  for (const worker of workers) {
    if (worker.state === "waiting-on-human") {
      waiting += 1;
      asks += Math.max(1, worker.pendingAsks);
    } else if (worker.state === "working") working += 1;
    else if (
      worker.state === "snoozed" ||
      worker.state === "rate-limited" ||
      worker.state === "blocked"
    )
      paused += 1;
    else if (worker.state === "failed") failed += 1;
  }
  return { waiting, working, paused, failed, asks };
}

export function sortByUrgency<T extends Pick<MissionWorker, "state" | "label" | "agent">>(
  workers: ReadonlyArray<T>,
): T[] {
  return workers.toSorted(
    (a, b) =>
      STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) ||
      a.label.localeCompare(b.label) ||
      a.agent.localeCompare(b.agent),
  );
}

export function runOf(view: MissionFeedView, worker: MissionWorker): MissionRunBar | null {
  if (worker.runId === null) return null;
  return view.runs.find((run) => run.runId === worker.runId) ?? null;
}

function finishedAt(worker: MissionWorker, view: MissionFeedView): number {
  const run = runOf(view, worker);
  return Date.parse(run?.finishedAt ?? worker.updatedAt);
}

/** Who sits in the office: finished workers pack up and leave ten minutes after finishing. */
export function officeWorkers(view: MissionFeedView, now: number): MissionWorker[] {
  return view.snapshot.workers.filter(
    (worker) => worker.state !== "finished" || now - finishedAt(worker, view) < FINISHED_LEAVES_MS,
  );
}
