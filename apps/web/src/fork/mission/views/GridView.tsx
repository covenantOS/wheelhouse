/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import type { MissionWorker } from "@t3tools/contracts";
import { SquareIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Shimmer } from "../../design/primitives/Shimmer";
import { identityColor } from "../feed/identity";
import {
  MACHINE_LABEL,
  STATE_TONE,
  cacheVerdict,
  formatCost,
  formatPercent,
  measuredHitRate,
  usageCeiling,
  stateLabel,
  sortByUrgency,
} from "../feed/model";
import { Thumb } from "../run/Thumb";

export interface GridViewProps {
  readonly workers: ReadonlyArray<MissionWorker>;
  readonly now: number;
  readonly selected: string | null;
  readonly onSelect: (agent: string) => void;
  readonly onStop?: (worker: MissionWorker) => void;
  readonly canStop: (worker: MissionWorker) => boolean;
}

export function GridView({ workers, now, selected, onSelect, onStop, canStop }: GridViewProps) {
  const sorted = sortByUrgency(workers.filter((worker) => worker.state !== "stopped"));
  if (sorted.length === 0) return <p className="wh-empty">No agents are running.</p>;
  return (
    <ul className="wh-grid" aria-label="Agent tabs">
      {sorted.map((worker) => {
        const measured = measuredHitRate(worker.usage);
        const ceiling = usageCeiling(worker.usage);
        const live = worker.state === "working";
        const stoppable =
          canStop(worker) && !["finished", "failed", "stopped"].includes(worker.state);
        return (
          <li
            key={worker.agent}
            className={cn(
              "wh-tile",
              `is-${STATE_TONE[worker.state]}`,
              worker.agent === selected && "is-selected",
            )}
          >
            <button
              type="button"
              className="wh-tile-open"
              onClick={() => onSelect(worker.agent)}
              aria-label={`${worker.label}, ${stateLabel(worker, now)}`}
            >
              <Thumb
                path={worker.thumbnailPath}
                label={worker.step ?? worker.label}
                className="wh-tile-thumb"
                live={live}
              />
            </button>
            <div className="wh-tile-body">
              <div className="wh-tile-name">
                <span
                  className="wh-swatch"
                  style={{ background: identityColor(worker) }}
                  aria-hidden="true"
                />
                <strong>{worker.label}</strong>
                <span>{worker.model}</span>
                <span className="wh-tile-machine">{MACHINE_LABEL[worker.machine]}</span>
              </div>
              <p className="wh-tile-step">
                {live ? (
                  <Shimmer>{worker.step ?? "Working"}</Shimmer>
                ) : (
                  (worker.step ?? stateLabel(worker, now))
                )}
              </p>
              <div className="wh-tile-foot">
                <span className={cn("wh-tone-chip", `is-${STATE_TONE[worker.state]}`)}>
                  {stateLabel(worker, now)}
                </span>
                {worker.costUsd !== null ? (
                  <span className="wh-num">{formatCost(worker.costUsd)}</span>
                ) : null}
                {measured !== null ? (
                  <span
                    className={cn(
                      "wh-num wh-cache-inline",
                      `is-${cacheVerdict(measured, ceiling, false)}`,
                    )}
                  >
                    {formatPercent(measured)} cached
                  </span>
                ) : null}
                {stoppable ? (
                  <button
                    type="button"
                    className="wh-stop"
                    onClick={() => onStop?.(worker)}
                    disabled={!onStop}
                  >
                    <SquareIcon aria-hidden="true" />
                    Stop
                  </button>
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
