/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import { CACHE_BLOCK_TOKENS, type ModelUsage } from "@t3tools/contracts";
import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";
import type { MissionFeedView, MissionRunBar } from "../feed/feedSchema";
import {
  MACHINE_LABEL,
  cacheVerdict,
  formatCost,
  formatPercent,
  formatTokens,
  measuredHitRate,
  runCeiling,
  usageCeiling,
  type CacheVerdict,
} from "../feed/model";

const STRIP_FLOOR = 0.5;

export interface CacheRow {
  readonly run: MissionRunBar;
  readonly model: string | null;
  readonly measured: number | null;
  readonly ceiling: number | null;
  readonly verdict: CacheVerdict;
}

export function cacheRows(view: MissionFeedView): CacheRow[] {
  const usageByRun = new Map<string, ReadonlyArray<ModelUsage>>();
  for (const worker of view.snapshot.workers)
    if (worker.runId) usageByRun.set(worker.runId, worker.usage);
  for (const receipt of view.receipts)
    if (!usageByRun.has(receipt.runId)) usageByRun.set(receipt.runId, receipt.usage);
  return view.runs
    .map((run) => {
      const usage = usageByRun.get(run.runId) ?? [];
      const measured = measuredHitRate(usage);
      const ceiling = runCeiling(run) ?? usageCeiling(usage);
      return {
        run,
        model: usage[0]?.model ?? null,
        measured,
        ceiling,
        verdict: cacheVerdict(measured, ceiling, run.preludeChanged),
      };
    })
    .filter((row) => row.measured !== null || row.run.preludeChanged)
    .toSorted(
      (a, b) =>
        Number(b.verdict === "prelude-changed") - Number(a.verdict === "prelude-changed") ||
        Number(b.verdict === "below-ceiling") - Number(a.verdict === "below-ceiling") ||
        b.run.startedAt.localeCompare(a.run.startedAt),
    );
}

const stripPosition = (value: number) =>
  `${(Math.max(0, value - STRIP_FLOOR) / (1 - STRIP_FLOOR)) * 100}%`;

export function CacheView({ view }: { readonly view: MissionFeedView }) {
  const rows = cacheRows(view);
  const spend = view.runs.reduce((sum, run) => sum + (run.costUsd ?? 0), 0);
  const below = rows.filter(
    (row) => row.verdict === "below-ceiling" || row.verdict === "prelude-changed",
  ).length;
  const totals = view.snapshot.workers
    .flatMap((worker) => worker.usage)
    .reduce(
      (sum, entry) => ({
        input: sum.input + entry.inputTokens,
        cached: sum.cached + entry.cachedInputTokens,
      }),
      { input: 0, cached: 0 },
    );
  return (
    <div className="wh-cache">
      <section className="wh-cache-summary" aria-label="Today">
        <div>
          <p className="wh-figure wh-num">{formatCost(spend) || "$0"}</p>
          <p>spent in the last 24 hours</p>
        </div>
        <div>
          <p className="wh-figure wh-num">
            {totals.input ? formatPercent(totals.cached / totals.input) : "None"}
          </p>
          <p>of input tokens came from cache</p>
        </div>
        <div>
          <p className={cn("wh-figure wh-num", below > 0 && "is-red")}>{below}</p>
          <p>{below === 1 ? "run" : "runs"} under the ceiling or with a changed prelude</p>
        </div>
        <p className="wh-cache-formula">
          Ceiling ={" "}
          <span>
            ⌊P ÷ {CACHE_BLOCK_TOKENS}⌋ × {CACHE_BLOCK_TOKENS} ÷ (P + D)
          </span>
          , for a stable prefix P and D new tokens a turn.
        </p>
      </section>

      <section className="wh-cache-models" aria-label="Uncached input per minute">
        <h2>Uncached input per minute</h2>
        {view.snapshot.cache.length === 0 ? (
          <p className="wh-empty">No model calls in the last minute.</p>
        ) : (
          <ul>
            {view.snapshot.cache.map((model) => {
              const ratio = model.limitPerMinute
                ? model.uncachedInputPerMinute / model.limitPerMinute
                : null;
              return (
                <li
                  key={model.model}
                  className={cn("wh-rate", ratio !== null && ratio > 0.8 && "is-hot")}
                >
                  <span className="wh-rate-name">{model.model}</span>
                  <span
                    className="wh-rate-meter"
                    role="meter"
                    aria-label={`${model.model} uncached input per minute`}
                    aria-valuemin={0}
                    aria-valuemax={model.limitPerMinute ?? model.uncachedInputPerMinute}
                    aria-valuenow={model.uncachedInputPerMinute}
                    style={{ "--fill": ratio ?? 0 } as CSSProperties}
                  >
                    <span />
                  </span>
                  <span className="wh-rate-figure wh-num">
                    {formatTokens(model.uncachedInputPerMinute)}
                    {model.limitPerMinute ? (
                      <span> of {formatTokens(model.limitPerMinute)}</span>
                    ) : (
                      <span> no limit</span>
                    )}
                  </span>
                  <span className="wh-rate-out wh-num">
                    {formatTokens(model.outputPerMinute)} out
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="wh-cache-runs" aria-label="Hit rate per run">
        <h2>Hit rate per run against its ceiling</h2>
        <table>
          <thead>
            <tr>
              <th scope="col">Run</th>
              <th scope="col" className="is-num">
                P
              </th>
              <th scope="col" className="is-num">
                D
              </th>
              <th scope="col" className="wh-strip-head">
                <span>50%</span>
                <span>100%</span>
              </th>
              <th scope="col" className="is-num">
                Measured
              </th>
              <th scope="col" className="is-num">
                Ceiling
              </th>
              <th scope="col" className="is-num">
                Cost
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.run.runId} className={`is-${row.verdict}`}>
                <th scope="row">
                  <span className="wh-cache-run">{row.run.title}</span>
                  <span className="wh-cache-sub">
                    {MACHINE_LABEL[row.run.machine]}
                    {row.model ? `, ${row.model}` : ""}
                    {row.verdict === "prelude-changed" ? ", prelude changed" : ""}
                  </span>
                </th>
                <td className="is-num wh-num">
                  {row.run.prefixTokens === null ? "" : formatTokens(row.run.prefixTokens)}
                </td>
                <td className="is-num wh-num">
                  {row.run.newTokensPerTurn === null ? "" : formatTokens(row.run.newTokensPerTurn)}
                </td>
                <td>
                  <span className="wh-strip" aria-hidden="true">
                    {row.ceiling !== null ? (
                      <span
                        className="wh-strip-ceiling"
                        style={{ left: stripPosition(row.ceiling) }}
                      />
                    ) : null}
                    {row.measured !== null ? (
                      <span
                        className="wh-strip-dot"
                        style={{ left: stripPosition(row.measured) }}
                      />
                    ) : null}
                  </span>
                </td>
                <td className="is-num wh-num">{formatPercent(row.measured, 1)}</td>
                <td className="is-num wh-num">{formatPercent(row.ceiling, 1)}</td>
                <td className="is-num wh-num">{formatCost(row.run.costUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
