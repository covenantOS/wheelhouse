import type {
  AgentRunId,
  MissionCacheModel,
  MissionGoal,
  MissionWorker,
  RunReceipt,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { MissionRunBar, MissionScheduled, MissionStepView } from "./feedSchema.ts";
import { emptySource, type MissionSourceResult } from "./joinFeed.ts";

export interface MissionRunRecord {
  readonly worker: MissionWorker;
  readonly bar: MissionRunBar;
  readonly steps: ReadonlyArray<MissionStepView>;
  readonly receipt: RunReceipt | null;
}

export interface MissionUsageSample {
  readonly model: string;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly at: number;
}

const MINUTE_MS = 60_000;

const MODEL_LIMITS: ReadonlyArray<readonly [RegExp, number]> = [
  [/deepseek/i, 400_000],
  [/kimi/i, 24_290],
];

const uncachedLimitFor = (model: string): number | null =>
  MODEL_LIMITS.find(([pattern]) => pattern.test(model))?.[1] ?? null;

export function cacheRates(
  samples: ReadonlyArray<MissionUsageSample>,
  now: number,
): MissionCacheModel[] {
  const byModel = new Map<string, { uncached: number; output: number }>();
  for (const sample of samples) {
    if (now - sample.at > MINUTE_MS) continue;
    const entry = byModel.get(sample.model) ?? { uncached: 0, output: 0 };
    entry.uncached += Math.max(0, sample.inputTokens - sample.cachedInputTokens);
    entry.output += sample.outputTokens;
    byModel.set(sample.model, entry);
  }
  return [...byModel.entries()].map(([model, rate]) => ({
    model,
    uncachedInputPerMinute: rate.uncached,
    outputPerMinute: rate.output,
    limitPerMinute: uncachedLimitFor(model),
  }));
}

/**
 * Where runs, goals, schedules and usage enter mission control on this machine. Run
 * store, the bot's goal list and the pi cache telemetry publish here; the feed reads `read`.
 */
export class MissionRunRegistry extends Context.Service<
  MissionRunRegistry,
  {
    readonly publish: (record: MissionRunRecord) => Effect.Effect<void>;
    readonly remove: (runId: AgentRunId) => Effect.Effect<void>;
    readonly setGoals: (goals: ReadonlyArray<MissionGoal>) => Effect.Effect<void>;
    readonly setScheduled: (entries: ReadonlyArray<MissionScheduled>) => Effect.Effect<void>;
    readonly recordUsage: (sample: MissionUsageSample) => Effect.Effect<void>;
    readonly read: (now: number) => Effect.Effect<MissionSourceResult>;
  }
>()("t3/fork/mission/MissionRunRegistry") {}

export const makeRunRegistry = Effect.sync(() => {
  const records = new Map<string, MissionRunRecord>();
  let goals: ReadonlyArray<MissionGoal> = [];
  let scheduled: ReadonlyArray<MissionScheduled> = [];
  let samples: MissionUsageSample[] = [];
  return MissionRunRegistry.of({
    publish: Effect.fn("MissionRunRegistry.publish")(function* (record: MissionRunRecord) {
      yield* Effect.sync(() => records.set(record.bar.runId, record));
    }),
    remove: Effect.fn("MissionRunRegistry.remove")(function* (runId: AgentRunId) {
      yield* Effect.sync(() => records.delete(runId));
    }),
    setGoals: Effect.fn("MissionRunRegistry.setGoals")(function* (
      next: ReadonlyArray<MissionGoal>,
    ) {
      yield* Effect.sync(() => {
        goals = next;
      });
    }),
    setScheduled: Effect.fn("MissionRunRegistry.setScheduled")(function* (
      next: ReadonlyArray<MissionScheduled>,
    ) {
      yield* Effect.sync(() => {
        scheduled = next;
      });
    }),
    recordUsage: Effect.fn("MissionRunRegistry.recordUsage")(function* (
      sample: MissionUsageSample,
    ) {
      yield* Effect.sync(() => {
        samples = samples.filter((entry) => sample.at - entry.at <= MINUTE_MS);
        samples.push(sample);
      });
    }),
    read: Effect.fn("MissionRunRegistry.read")(function* (now: number) {
      const all = yield* Effect.sync(() => [...records.values()]);
      return {
        ...emptySource("runs"),
        workers: all.map((record) => record.worker),
        runs: all.map((record) => record.bar),
        steps: all.flatMap((record) => record.steps),
        receipts: all.flatMap((record) => (record.receipt ? [record.receipt] : [])),
        goals,
        scheduled,
        cache: cacheRates(samples, now),
      } satisfies MissionSourceResult;
    }),
  });
});

export const layer = Layer.effect(MissionRunRegistry, makeRunRegistry);
