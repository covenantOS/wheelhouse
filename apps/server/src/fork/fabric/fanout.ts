import type { WheelhouseMachine } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type { JobBoard } from "./board.ts";
import {
  WorkerFailure,
  type WorkerOutcome,
  type WorkerPort,
  type WorkerReport,
  type WorkerSpec,
} from "./ports.ts";

export interface MachineLane {
  readonly port: WorkerPort;
  readonly slots: number;
}

export interface FanoutResult {
  readonly spec: WorkerSpec;
  readonly machine: WheelhouseMachine;
  readonly outcome: WorkerOutcome | null;
  readonly failure: WorkerFailure | null;
  readonly attempts: number;
}

export interface FanoutOptions {
  readonly items: ReadonlyArray<WorkerSpec>;
  readonly lanes: ReadonlyArray<MachineLane>;
  readonly board: JobBoard;
  /** At most this many retries of one item after a rate limit. */
  readonly maxRateLimitRetries?: number;
  /** Runs after each item settles, before its lane takes the next one. */
  readonly onSettled?: (result: FanoutResult) => Effect.Effect<void>;
}

const DEFAULT_RETRIES = 5;
const MIN_PAUSE_MS = 250;
const MAX_PAUSE_MS = 10 * 60_000;

export interface Pacer {
  readonly waitTurn: Effect.Effect<void>;
  readonly penalize: (ms: number) => Effect.Effect<number>;
}

/**
 * Backs the whole fan-out off together when one worker hits a rate limit (2.2 rule 8): every lane
 * waits for the same `Retry-After` instead of each finding the limit again.
 */
const makePacer = (): Pacer => {
  let blockedUntil = 0;
  return {
    waitTurn: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (blockedUntil > now) yield* Effect.sleep(Duration.millis(blockedUntil - now));
    }),
    penalize: Effect.fn("Pacer.penalize")(function* (ms: number) {
      const now = yield* Clock.currentTimeMillis;
      const until = now + Math.min(MAX_PAUSE_MS, Math.max(MIN_PAUSE_MS, ms));
      blockedUntil = Math.max(blockedUntil, until);
      return blockedUntil;
    }),
  };
};

const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

/**
 * Runs every item on the machines' lanes. A lane is one slot on one machine; lanes pull the next
 * queued item as they free up, so a slow row never blocks the rest. Items keep their input order
 * in the result. A rate limit pauses the whole fan-out for its `Retry-After`, then retries.
 */
export const runFanout = Effect.fn("Fanout.run")(function* (
  options: FanoutOptions,
): Effect.fn.Return<ReadonlyArray<FanoutResult>> {
  const pacer = makePacer();
  const retries = options.maxRateLimitRetries ?? DEFAULT_RETRIES;
  const queue = [...options.items.entries()];
  const results = new Array<FanoutResult>(options.items.length);
  const lanes = options.lanes.flatMap((lane) =>
    Array.from({ length: Math.max(0, lane.slots) }, () => lane),
  );

  const runOne = Effect.fn("Fanout.runOne")(function* (item: WorkerSpec, lane: MachineLane) {
    const spec: WorkerSpec = { ...item, machine: lane.port.machine };
    yield* options.board.start(spec.runId);
    yield* options.board.report(spec.runId, { machine: lane.port.machine });
    const report = (update: WorkerReport) => options.board.report(spec.runId, update);
    let attempts = 0;
    for (;;) {
      attempts += 1;
      yield* pacer.waitTurn;
      const run = lane.port
        .run(spec, report)
        .pipe(Effect.onInterrupt(() => lane.port.cancel(spec)));
      const settled = yield* Effect.match(run, {
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      });
      if (settled.ok) {
        yield* options.board.finish(spec.runId, settled.value);
        return {
          spec,
          machine: lane.port.machine,
          outcome: settled.value,
          failure: null,
          attempts,
        } satisfies FanoutResult;
      }
      const failure: WorkerFailure | undefined = settled.error;
      if (failure?.reason === "rate-limited" && attempts <= retries) {
        const until = yield* pacer.penalize(failure.retryAfterMs ?? MIN_PAUSE_MS);
        yield* options.board.pause(spec.runId, iso(until));
        continue;
      }
      const detail = failure?.detail ?? "The worker stopped unexpectedly.";
      yield* options.board.fail(
        spec.runId,
        detail,
        failure?.reason === "refused" ? "blocked" : "failed",
      );
      return {
        spec,
        machine: lane.port.machine,
        outcome: null,
        failure: failure ?? new WorkerFailure({ reason: "failed", detail, retryAfterMs: null }),
        attempts,
      } satisfies FanoutResult;
    }
  });

  const pump = Effect.fn("Fanout.pump")(function* (lane: MachineLane) {
    for (;;) {
      const next = queue.shift();
      if (next === undefined) return;
      const [index, item] = next;
      const result = yield* runOne(item, lane);
      results[index] = result;
      if (options.onSettled !== undefined) yield* options.onSettled(result);
    }
  });

  yield* Effect.forEach(lanes, pump, { concurrency: "unbounded", discard: true });
  return results;
});
