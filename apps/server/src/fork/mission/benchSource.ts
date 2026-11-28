import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { MissionBenchPoint } from "./feedSchema.ts";

const NIGHTS = 30;

const BenchLine = Schema.Struct({
  task: Schema.optional(Schema.String),
  pass: Schema.optional(Schema.NullOr(Schema.Boolean)),
  wallMs: Schema.optional(Schema.Number),
  cacheHit: Schema.optional(Schema.NullOr(Schema.Number)),
});
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(BenchLine));

export function foldBenchNight(night: string, lines: ReadonlyArray<string>): MissionBenchPoint[] {
  const tasks = new Map<
    string,
    { passed: number; total: number; wall: number[]; hits: number[] }
  >();
  for (const line of lines) {
    if (!line.trim()) continue;
    const decoded = decodeLine(line);
    if (decoded._tag === "None") continue;
    const row = decoded.value;
    if (!row.task?.trim()) continue;
    const task = row.task.trim().slice(0, 128);
    const entry = tasks.get(task) ?? { passed: 0, total: 0, wall: [], hits: [] };
    entry.total += 1;
    if (row.pass === true) entry.passed += 1;
    if (row.wallMs !== undefined && Number.isFinite(row.wallMs) && row.wallMs >= 0)
      entry.wall.push(row.wallMs);
    if (typeof row.cacheHit === "number" && Number.isFinite(row.cacheHit))
      entry.hits.push(row.cacheHit);
    tasks.set(task, entry);
  }
  return [...tasks.entries()].map(([task, entry]) => {
    const wall = entry.wall.toSorted((a, b) => a - b);
    return {
      night,
      task,
      passed: entry.passed,
      total: entry.total,
      wallMs: Math.round(wall[Math.floor(wall.length / 2)] ?? 0),
      cacheHit: entry.hits.length
        ? entry.hits.reduce((sum, hit) => sum + hit, 0) / entry.hits.length
        : null,
    };
  });
}

/** Reads the nightly benchmark files Wheelhouse Server writes (`bench-YYYY-MM-DD.jsonl`). */
export const readBenchHistory = Effect.fn("MissionBench.read")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = (yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => [])))
    .filter((name) => /^bench-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
    .toSorted()
    .slice(-NIGHTS);
  const nights = yield* Effect.forEach(
    files,
    (name) =>
      fs.readFileString(path.join(directory, name)).pipe(
        Effect.orElseSucceed(() => ""),
        Effect.map((text) => foldBenchNight(name.slice(6, 16), text.split("\n"))),
      ),
    { concurrency: 4 },
  );
  return nights.flat();
});
