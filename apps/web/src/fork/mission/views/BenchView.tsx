/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";
import type { MissionBenchPoint } from "../feed/feedSchema";
import { formatPercent } from "../feed/model";

interface TaskRow {
  readonly task: string;
  readonly nights: ReadonlyArray<MissionBenchPoint | null>;
  readonly latest: MissionBenchPoint | null;
}

export function benchTable(points: ReadonlyArray<MissionBenchPoint>) {
  const nights = [...new Set(points.map((point) => point.night))].toSorted();
  const tasks = [...new Set(points.map((point) => point.task))].toSorted();
  const byKey = new Map(points.map((point) => [`${point.night}|${point.task}`, point]));
  const rows: TaskRow[] = tasks.map((task) => {
    const cells = nights.map((night) => byKey.get(`${night}|${task}`) ?? null);
    return { task, nights: cells, latest: cells.findLast((cell) => cell !== null) ?? null };
  });
  const passRate = nights.map((night) => {
    const tonight = points.filter((point) => point.night === night);
    const total = tonight.reduce((sum, point) => sum + point.total, 0);
    return {
      night,
      rate: total ? tonight.reduce((sum, point) => sum + point.passed, 0) / total : null,
    };
  });
  return { nights, rows, passRate };
}

const BENCH_TARGET = 0.95;
const CHART_FLOOR = 0.5;
const chartFill = (rate: number | null) =>
  rate === null ? 0 : Math.max(0.02, (rate - CHART_FLOOR) / (1 - CHART_FLOOR));

const nightLabel = (night: string) =>
  new Date(`${night}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric" });

export function BenchView({ points }: { readonly points: ReadonlyArray<MissionBenchPoint> }) {
  if (points.length === 0) return <p className="wh-empty">No nightly benchmark runs yet.</p>;
  const { nights, rows, passRate } = benchTable(points);
  const latest = passRate.at(-1)?.rate ?? null;
  return (
    <div className="wh-bench">
      <section className="wh-bench-trend" aria-label="Pass rate by night">
        <div>
          <p className="wh-figure wh-num">{formatPercent(latest)}</p>
          <p>passed last night, {rows.length} tasks</p>
        </div>
        <div
          className="wh-bench-chart"
          style={{ "--target": chartFill(BENCH_TARGET) } as CSSProperties}
        >
          <ol
            className="wh-bench-bars"
            aria-label={`Pass rate by night, target ${formatPercent(BENCH_TARGET)}`}
          >
            {passRate.map(({ night, rate }) => (
              <li
                key={night}
                style={{ "--fill": chartFill(rate) } as CSSProperties}
                className={cn(rate !== null && rate < BENCH_TARGET && "is-low")}
                aria-label={`${nightLabel(night)}: ${formatPercent(rate)}`}
              >
                <span />
              </li>
            ))}
          </ol>
          <span className="wh-bench-target" aria-hidden="true">
            <span>Target {formatPercent(BENCH_TARGET)}</span>
          </span>
        </div>
        <p className="wh-bench-range">
          <span>{nightLabel(nights[0]!)}</span>
          <span>{nightLabel(nights.at(-1)!)}</span>
        </p>
      </section>
      <table className="wh-bench-table">
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col">Last {nights.length} nights</th>
            <th scope="col" className="is-num">
              Median time
            </th>
            <th scope="col" className="is-num">
              Cache
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.task}>
              <th scope="row">{row.task}</th>
              <td>
                <ol className="wh-bench-cells" aria-label={`${row.task} by night`}>
                  {row.nights.map((cell, index) => (
                    <li
                      key={nights[index]}
                      className={cn(
                        cell === null
                          ? "is-none"
                          : cell.passed === cell.total
                            ? "is-pass"
                            : cell.passed === 0
                              ? "is-fail"
                              : "is-partial",
                      )}
                      aria-label={
                        cell
                          ? `${nightLabel(cell.night)}: ${cell.passed} of ${cell.total}`
                          : "No run"
                      }
                    />
                  ))}
                </ol>
              </td>
              <td className="is-num wh-num">
                {row.latest ? `${(row.latest.wallMs / 1000).toFixed(1)} s` : ""}
              </td>
              <td className="is-num wh-num">{formatPercent(row.latest?.cacheHit ?? null)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
