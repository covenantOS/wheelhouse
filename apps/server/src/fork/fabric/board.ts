import {
  type AgentKey,
  type AgentRunId,
  type MissionWorker,
  type ModelUsage,
  type RunState,
  type WheelhouseMachine,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { MissionRunRecord } from "../mission/MissionRunRegistry.ts";
import type { WorkerOutcome, WorkerReport } from "./ports.ts";

/** What the board needs from mission control; `MissionRunRegistry` satisfies it. */
export interface BoardSink {
  readonly publish: (record: MissionRunRecord) => Effect.Effect<void>;
  readonly remove: (runId: AgentRunId) => Effect.Effect<void>;
}

export type BoardKind = "spawn" | "sheet" | "compete";

export interface BoardRowInput {
  readonly runId: AgentRunId;
  readonly key: string;
  readonly label: string;
  readonly machine: WheelhouseMachine;
  readonly agent: AgentKey;
  readonly prefixTokens: number | null;
  readonly newTokensPerTurn: number | null;
  readonly preludeChanged?: boolean;
}

interface RowState {
  readonly input: BoardRowInput;
  machine: WheelhouseMachine;
  state: RunState;
  step: string | null;
  model: string | null;
  costUsd: number | null;
  usage: ReadonlyArray<ModelUsage>;
  pendingAsks: number;
  startedAt: string | null;
  finishedAt: string | null;
  resumesAt: string | null;
  stepIndex: number;
}

export interface BoardCounts {
  readonly total: number;
  readonly queued: number;
  readonly working: number;
  readonly waiting: number;
  readonly done: number;
  readonly failed: number;
}

export interface JobBoard {
  readonly jobRunId: AgentRunId;
  readonly open: (rows: ReadonlyArray<BoardRowInput>) => Effect.Effect<void>;
  readonly start: (runId: AgentRunId) => Effect.Effect<void>;
  readonly report: (runId: AgentRunId, update: WorkerReport) => Effect.Effect<void>;
  readonly pause: (runId: AgentRunId, resumesAt: string) => Effect.Effect<void>;
  readonly finish: (runId: AgentRunId, outcome: WorkerOutcome) => Effect.Effect<void>;
  readonly fail: (runId: AgentRunId, detail: string, state?: RunState) => Effect.Effect<void>;
  readonly counts: Effect.Effect<BoardCounts>;
  readonly close: Effect.Effect<void>;
}

export interface JobBoardOptions {
  readonly jobRunId: AgentRunId;
  readonly kind: BoardKind;
  readonly title: string;
  readonly personaKey: AgentKey;
  readonly machine: WheelhouseMachine;
  readonly sink: BoardSink;
  readonly nowIso: Effect.Effect<string>;
}

const QUEUED: RunState = "snoozed";
const TERMINAL: ReadonlySet<RunState> = new Set(["finished", "failed", "stopped"]);

/**
 * One progress board per fan-out: a parent run for the job and
 * one child run per worker, all published to mission control's `MissionRunRegistry`. A queued row
 * shows as snoozed with no wake time, which mission control draws as waiting its turn.
 */
export function makeJobBoard(options: JobBoardOptions): JobBoard {
  const rows = new Map<AgentRunId, RowState>();
  let jobStartedAt: string | null = null;
  let jobFinishedAt: string | null = null;

  const countsNow = (): BoardCounts => {
    const all = [...rows.values()];
    return {
      total: all.length,
      queued: all.filter((row) => row.state === QUEUED).length,
      working: all.filter((row) => row.state === "working" || row.state === "rate-limited").length,
      waiting: all.filter((row) => row.state === "waiting-on-human").length,
      done: all.filter((row) => row.state === "finished").length,
      failed: all.filter((row) => row.state === "failed" || row.state === "stopped").length,
    };
  };

  const jobState = (): RunState => {
    const all = [...rows.values()];
    if (all.length > 0 && all.every((row) => TERMINAL.has(row.state))) {
      return all.some((row) => row.state === "finished") ? "finished" : "failed";
    }
    return "working";
  };

  const worker = (row: RowState, now: string): MissionWorker => ({
    agent: row.input.agent,
    label: row.input.label.slice(0, 128),
    machine: row.machine,
    state: row.state,
    runId: row.input.runId,
    parentRunId: options.jobRunId,
    step: row.step,
    model: row.model,
    costUsd: row.costUsd,
    usage: row.usage,
    resumesAt: row.resumesAt,
    thumbnailPath: null,
    pendingAsks: row.pendingAsks,
    updatedAt: now,
  });

  const rowRecord = (row: RowState, now: string): MissionRunRecord => ({
    worker: worker(row, now),
    bar: {
      runId: row.input.runId,
      parentRunId: options.jobRunId,
      agent: row.input.agent,
      machine: row.machine,
      title: row.input.label.slice(0, 256),
      state: row.state,
      startedAt: row.startedAt ?? now,
      finishedAt: row.finishedAt,
      preludeChanged: row.input.preludeChanged ?? false,
      prefixTokens: row.input.prefixTokens,
      newTokensPerTurn: row.input.newTokensPerTurn,
      costUsd: row.costUsd,
    },
    steps:
      row.step === null
        ? []
        : [
            {
              runId: row.input.runId,
              index: row.stepIndex,
              title: row.step.slice(0, 256),
              at: now,
              status: TERMINAL.has(row.state)
                ? row.state === "finished"
                  ? "done"
                  : "failed"
                : "running",
              beforeThumbnail: null,
              afterThumbnail: null,
            },
          ],
    receipt: null,
  });

  const jobRecord = (now: string): MissionRunRecord => {
    const counts = countsNow();
    const all = [...rows.values()];
    const usage = all.flatMap((row) => row.usage);
    const costs = all.map((row) => row.costUsd).filter((cost): cost is number => cost !== null);
    const state = jobState();
    const label = `${options.title}: ${counts.done + counts.failed} of ${counts.total}`;
    return {
      worker: {
        agent: options.personaKey,
        label: label.slice(0, 128),
        machine: options.machine,
        state,
        runId: options.jobRunId,
        parentRunId: null,
        step: `${counts.working} working, ${counts.queued} queued, ${counts.failed} failed`,
        model: null,
        costUsd: costs.length === 0 ? null : costs.reduce((total, cost) => total + cost, 0),
        usage,
        resumesAt: null,
        thumbnailPath: null,
        pendingAsks: all.reduce((total, row) => total + row.pendingAsks, 0),
        updatedAt: now,
      },
      bar: {
        runId: options.jobRunId,
        parentRunId: null,
        agent: options.personaKey,
        machine: options.machine,
        title: label.slice(0, 256),
        state,
        startedAt: jobStartedAt ?? now,
        finishedAt: jobFinishedAt,
        preludeChanged: all.some((row) => row.input.preludeChanged === true),
        prefixTokens:
          all.find((row) => row.input.prefixTokens !== null)?.input.prefixTokens ?? null,
        newTokensPerTurn: null,
        costUsd: costs.length === 0 ? null : costs.reduce((total, cost) => total + cost, 0),
      },
      steps: [],
      receipt: null,
    };
  };

  const publishRow = Effect.fn("Board.publishRow")(function* (row: RowState) {
    const now = yield* options.nowIso;
    yield* options.sink.publish(rowRecord(row, now));
    if (jobState() !== "working" && jobFinishedAt === null) jobFinishedAt = now;
    yield* options.sink.publish(jobRecord(now));
  });

  const find = (runId: AgentRunId) => rows.get(runId);

  return {
    jobRunId: options.jobRunId,
    open: Effect.fn("Board.open")(function* (inputs: ReadonlyArray<BoardRowInput>) {
      const now = yield* options.nowIso;
      jobStartedAt ??= now;
      for (const input of inputs) {
        const row: RowState = {
          input,
          machine: input.machine,
          state: QUEUED,
          step: "Waiting its turn",
          model: null,
          costUsd: null,
          usage: [],
          pendingAsks: 0,
          startedAt: null,
          finishedAt: null,
          resumesAt: null,
          stepIndex: 0,
        };
        rows.set(input.runId, row);
        yield* options.sink.publish(rowRecord(row, now));
      }
      yield* options.sink.publish(jobRecord(now));
    }),
    start: (runId) => {
      const row = find(runId);
      if (row === undefined) return Effect.void;
      return Effect.gen(function* () {
        row.state = "working";
        row.startedAt ??= yield* options.nowIso;
        row.resumesAt = null;
        row.step = "Started";
        yield* publishRow(row);
      });
    },
    report: (runId, update) => {
      const row = find(runId);
      if (row === undefined) return Effect.void;
      return Effect.gen(function* () {
        if (update.state !== undefined) row.state = update.state;
        if (update.machine !== undefined) row.machine = update.machine;
        if (update.step !== undefined) {
          row.step = update.step;
          row.stepIndex += 1;
        }
        if (update.model !== undefined) row.model = update.model;
        if (update.costUsd !== undefined) row.costUsd = update.costUsd;
        if (update.usage !== undefined) row.usage = update.usage;
        if (update.pendingAsks !== undefined) row.pendingAsks = update.pendingAsks;
        yield* publishRow(row);
      });
    },
    pause: (runId, resumesAt) => {
      const row = find(runId);
      if (row === undefined) return Effect.void;
      return Effect.gen(function* () {
        row.state = "rate-limited";
        row.resumesAt = resumesAt;
        row.step = "Waiting for the model's rate limit";
        row.stepIndex += 1;
        yield* publishRow(row);
      });
    },
    finish: (runId, outcome) => {
      const row = find(runId);
      if (row === undefined) return Effect.void;
      return Effect.gen(function* () {
        row.state =
          outcome.status === "finished"
            ? "finished"
            : outcome.status === "stopped"
              ? "stopped"
              : "failed";
        row.finishedAt = yield* options.nowIso;
        row.resumesAt = null;
        row.costUsd = outcome.costUsd ?? row.costUsd;
        row.usage = outcome.usage.length > 0 ? outcome.usage : row.usage;
        row.step = `${outcome.verification.passed} checks passed, ${outcome.verification.failed} failed`;
        row.stepIndex += 1;
        yield* publishRow(row);
      });
    },
    fail: (runId, detail, state = "failed") => {
      const row = find(runId);
      if (row === undefined) return Effect.void;
      return Effect.gen(function* () {
        row.state = state;
        row.finishedAt = yield* options.nowIso;
        row.resumesAt = null;
        row.step = detail.slice(0, 240);
        row.stepIndex += 1;
        yield* publishRow(row);
      });
    },
    counts: Effect.sync(countsNow),
    close: Effect.gen(function* () {
      yield* options.sink.remove(options.jobRunId);
      for (const runId of rows.keys()) yield* options.sink.remove(runId);
    }),
  };
}
