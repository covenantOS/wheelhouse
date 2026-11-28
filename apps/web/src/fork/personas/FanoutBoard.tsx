/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in personas.css and design.css. */
import { useEffect, useRef } from "react";

import { cn } from "~/lib/utils";

import { Surface } from "../design/primitives/Surface";
import { costText, resumeText, rowStatus, type FanoutJob, type FanoutRow } from "./fanoutModel";

const MACHINE_LABEL: Readonly<Record<string, string>> = {
  pc: "PC",
  mac: "Mac",
  lewis: "Lewis",
  cloud: "Cloud",
};

const STATUS_LABEL: Readonly<Record<ReturnType<typeof rowStatus>, string>> = {
  queued: "Queued",
  working: "Working",
  waiting: "Needs you",
  paused: "Paused",
  done: "Done",
  failed: "Failed",
};

function Segments({ job }: { readonly job: FanoutJob }) {
  const { counts } = job;
  const parts: ReadonlyArray<readonly [string, number]> = [
    ["done", counts.done],
    ["working", counts.working],
    ["waiting", counts.waiting],
    ["failed", counts.failed],
    ["queued", counts.queued],
  ];
  return (
    <div
      className="wh-fanout-bar"
      role="progressbar"
      aria-label={`${String(counts.done)} of ${String(counts.total)} done`}
      aria-valuemin={0}
      aria-valuemax={counts.total}
      aria-valuenow={counts.done}
    >
      {parts.map(([name, value]) =>
        value === 0 ? null : (
          <span
            key={name}
            className={cn("wh-fanout-seg", `is-${name}`)}
            style={{ flexGrow: value }}
          />
        ),
      )}
    </div>
  );
}

function Row({ row, nowMs }: { readonly row: FanoutRow; readonly nowMs: number }) {
  const status = rowStatus(row);
  const resume = resumeText(row.resumesAt, nowMs);
  return (
    <li className={cn("wh-fanout-row", `is-${status}`)} data-status={status}>
      <span className="wh-fanout-dot" aria-hidden />
      <span className="wh-fanout-label">{row.label}</span>
      <span className="wh-fanout-step">
        {status === "paused" && resume !== null
          ? resume
          : status === "queued"
            ? "Waiting its turn"
            : (row.step ?? "")}
      </span>
      <span className="wh-fanout-machine">{MACHINE_LABEL[row.machine] ?? row.machine}</span>
      <span className="wh-fanout-cost">{costText(row.costUsd)}</span>
      <span className="wh-fanout-state">{STATUS_LABEL[status]}</span>
    </li>
  );
}

export interface FanoutBoardProps {
  readonly job: FanoutJob;
  readonly nowMs: number;
  readonly className?: string;
}

/** One fan-out: a count, a segmented bar and a row per child, fed by the mission feed. */
export function FanoutBoard({ job, nowMs, className }: FanoutBoardProps) {
  const { counts } = job;
  const list = useRef<HTMLUListElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one scroll on open so the first unfinished row is in view; rows never reorder
  useEffect(() => {
    const element = list.current;
    const first = element?.querySelector<HTMLElement>("[data-status]:not([data-status='done'])");
    if (element && first) element.scrollTop = Math.max(0, first.offsetTop - element.offsetTop - 4);
  }, []);
  const machines = Object.entries(job.machines)
    .map(([machine, count]) => `${MACHINE_LABEL[machine] ?? machine} ${String(count)}`)
    .join(" · ");
  return (
    <Surface
      level="popover"
      className={cn("wh-fanout", className)}
      aria-label={`${job.title} fan-out`}
    >
      <header className="wh-fanout-head">
        <div className="wh-fanout-heading">
          <span className="wh-fanout-title">{job.title}</span>
          <span className="wh-fanout-count">
            {counts.done + counts.failed} of {counts.total}
          </span>
        </div>
        <div className="wh-fanout-meta">
          {machines === "" ? null : <span>{machines}</span>}
          {job.costUsd === null ? null : (
            <span className="wh-fanout-serial">{costText(job.costUsd)}</span>
          )}
          {job.preludeChanged ? <span className="wh-fanout-flag">Prelude changed</span> : null}
        </div>
      </header>
      <Segments job={job} />
      <ul ref={list} className="wh-fanout-rows">
        {job.rows.map((row) => (
          <Row key={row.runId} row={row} nowMs={nowMs} />
        ))}
      </ul>
    </Surface>
  );
}
