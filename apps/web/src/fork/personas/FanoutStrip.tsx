/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in personas.css and design.css. */
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import { useLiveMissionFeed } from "../mission/feed/useMissionFeed";
import type { ForkSlotProps } from "../slots";
import { FanoutBoard } from "./FanoutBoard";
import { publishFanoutJobs, toggleFanoutOpen, useFanoutState } from "./fanoutStore";
import { groupFanouts, stripJobs, type FanoutJob } from "./fanoutModel";

export interface FanoutStripViewProps {
  readonly jobs: ReadonlyArray<FanoutJob>;
  readonly open: boolean;
  readonly onToggle: () => void;
}

/** A thin line while a fan-out runs. Nothing renders when none is running. */
function FanoutStripView({ jobs, open, onToggle }: FanoutStripViewProps) {
  const job = jobs[0];
  if (job === undefined) return null;
  const { counts } = job;
  const percent = (value: number) =>
    `${String(counts.total === 0 ? 0 : (value / counts.total) * 100)}%`;
  return (
    <div className="wh-fanout-strip">
      <button
        type="button"
        className="wh-fanout-pill"
        aria-expanded={open}
        aria-label={`${job.title} ${String(counts.done + counts.failed)} of ${String(counts.total)}`}
        onClick={onToggle}
      >
        <span className="wh-fanout-pill-bar" aria-hidden>
          <span className="wh-fanout-pill-fill is-done" style={{ width: percent(counts.done) }} />
          <span
            className="wh-fanout-pill-fill is-failed"
            style={{ width: percent(counts.failed) }}
          />
        </span>
        <span className="wh-fanout-pill-text">
          {job.title} {counts.done + counts.failed} of {counts.total}
          {counts.working > 0 ? ` · ${String(counts.working)} working` : ""}
          {counts.waiting > 0 ? ` · ${String(counts.waiting)} need you` : ""}
          {counts.failed > 0 ? ` · ${String(counts.failed)} failed` : ""}
        </span>
        <span className={cn("wh-fanout-pill-caret", open && "is-open")} aria-hidden />
      </button>
    </div>
  );
}

/** The strip fed from the store; the panel's board reads the same store. */
export function FanoutStripConnected() {
  const state = useFanoutState();
  return <FanoutStripView jobs={state.jobs} open={state.open} onToggle={toggleFanoutOpen} />;
}

/** The board inline in the panel: the page area is a native surface that would cover a popover. */
export function FanoutPanelBoard() {
  const state = useFanoutState();
  const job = state.jobs[0];
  if (!state.open || job === undefined) return null;
  return <FanoutBoard className="wh-fanout-inline" job={job} nowMs={state.nowMs} />;
}

export function FanoutStrip(_props: ForkSlotProps) {
  const feed = useLiveMissionFeed(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a one second clock for resume countdowns
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const jobs = feed.view === null ? [] : stripJobs(groupFanouts(feed.view), nowMs);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the live feed into the store the panel reads
  useEffect(() => {
    publishFanoutJobs(jobs, nowMs);
  });
  return <FanoutStripConnected />;
}
