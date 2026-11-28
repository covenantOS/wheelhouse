import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as NodeOS from "node:os";

/**
 * reads nightly benchmark history.
 * The Wheelhouse Server bench runner appends one JSON object per task result to
 * <wheelhouse-home>/bench/bench-YYYY-MM-DD.jsonl. This service folds those files
 * into per-task status for the settings/digest surfaces.
 */

export interface BenchHistoryRow {
  readonly recordedAt: string;
  readonly task: string;
  readonly target: string;
  readonly model: string | null;
  readonly run: number;
  readonly attempt: number;
  readonly pass: boolean | null;
  readonly status: string;
  readonly wallMs: number;
  readonly sessionId: string | null;
  readonly modelCalls: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly provider: string | null;
  readonly cacheHit: number;
  readonly replayHit: boolean | null;
  readonly reason: string | null;
}

export interface TaskStatus {
  readonly task: string;
  readonly lastStatus: string;
  readonly lastPass: boolean | null;
  readonly lastWallMs: number;
  readonly lastRunAt: string;
  readonly runs: number;
  readonly passes: number;
}

export class BenchHistoryError extends Schema.TaggedError<BenchHistoryError>()(
  "BenchHistoryError",
  {
    message: Schema.String,
  },
) {}

export class BenchHistory extends Context.Service<
  BenchHistory,
  {
    readonly rows: (options?: {
      task?: string;
      since?: string;
      limit?: number;
    }) => Effect.Effect<readonly BenchHistoryRow[], BenchHistoryError>;
    readonly latestByTask: () => Effect.Effect<readonly TaskStatus[], BenchHistoryError>;
  }
>()("t3/fork/bench/BenchHistory") {}

const decodeJsonlLine = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

export const layer = Layer.effect(
  BenchHistory,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const benchDir = () =>
      process.env.SLP_WHEELHOUSE_BENCH_DIR ??
      path.join(
        process.env.WHEELHOUSE_HOME ?? path.join(NodeOS.homedir(), ".local", "share", "wheelhouse"),
        "bench",
      );

    const readJsonl = Effect.fn("BenchHistory.readJsonl")(function* (dir: string) {
      const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
      const files = names
        .filter((name) => name.startsWith("bench-") && name.endsWith(".jsonl"))
        .sort();
      const rows: BenchHistoryRow[] = [];
      for (const file of files) {
        const content = yield* fs.readFileString(path.join(dir, file));
        for (const line of content.split("\n")) {
          if (!line.trim()) continue;
          const parsed = yield* decodeJsonlLine(line).pipe(Effect.option);
          if (parsed._tag === "Some") rows.push(parsed.value as BenchHistoryRow);
        }
      }
      return rows;
    });

    const failed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.mapError((error) => new BenchHistoryError({ message: String(error) })));

    return BenchHistory.of({
      rows: Effect.fn("BenchHistory.rows")((options) =>
        failed(
          Effect.map(readJsonl(benchDir()), (rows) => {
            let filtered = rows;
            if (options?.task) filtered = filtered.filter((r) => r.task === options.task);
            if (options?.since) filtered = filtered.filter((r) => r.recordedAt >= options.since!);
            if (options?.limit) filtered = filtered.slice(-options.limit);
            return filtered;
          }),
        ),
      ),
      latestByTask: Effect.fn("BenchHistory.latestByTask")(() =>
        failed(
          Effect.map(readJsonl(benchDir()), (rows) => {
            const byTask = new Map<
              string,
              { last: BenchHistoryRow; runs: number; passes: number }
            >();
            for (const row of rows) {
              const entry = byTask.get(row.task) ?? { last: row, runs: 0, passes: 0 };
              entry.runs += 1;
              if (row.pass === true) entry.passes += 1;
              if (row.recordedAt >= entry.last.recordedAt) entry.last = row;
              byTask.set(row.task, entry);
            }
            return [...byTask.entries()].map(([task, e]): TaskStatus => ({
              task,
              lastStatus: e.last.status,
              lastPass: e.last.pass,
              lastWallMs: e.last.wallMs,
              lastRunAt: e.last.recordedAt,
              runs: e.runs,
              passes: e.passes,
            }));
          }),
        ),
      ),
    });
  }),
);
