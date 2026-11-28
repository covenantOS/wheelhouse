/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import type { WheelhouseMachine } from "@t3tools/contracts";
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "~/lib/utils";
import type { MissionFeedView, MissionRunBar, MissionScheduled } from "../feed/feedSchema";
import { MACHINES, MACHINE_LABEL, STATE_TONE, formatClock } from "../feed/model";

const ZOOMS = [
  { id: "24h", label: "24 h", past: 24 * 3_600_000, ahead: 6 * 3_600_000, tickHours: 3 },
  { id: "6h", label: "6 h", past: 6 * 3_600_000, ahead: 2 * 3_600_000, tickHours: 1 },
  { id: "1h", label: "1 h", past: 3_600_000, ahead: 20 * 60_000, tickHours: 0.25 },
] as const;
type ZoomId = (typeof ZOOMS)[number]["id"];
const MAX_ROWS = 16;
const SCHEDULED_SPAN_MS = 18 * 60_000;

interface PlacedRun {
  readonly run: MissionRunBar;
  readonly row: number;
  readonly start: number;
  readonly end: number;
}

export function packRuns(
  runs: ReadonlyArray<MissionRunBar>,
  now: number,
  from: number,
): PlacedRun[] {
  const rowsEnd: number[] = [];
  return runs
    .map((run) => ({
      run,
      start: Math.max(from, Date.parse(run.startedAt)),
      end: run.finishedAt ? Date.parse(run.finishedAt) : now,
    }))
    .filter((entry) => entry.end >= from)
    .toSorted((a, b) => a.start - b.start)
    .map((entry) => {
      let row = rowsEnd.findIndex((end) => end <= entry.start);
      if (row === -1) {
        row = rowsEnd.length < MAX_ROWS ? rowsEnd.length : rowsEnd.indexOf(Math.min(...rowsEnd));
      }
      rowsEnd[row] = Math.max(entry.end, entry.start + 4 * 60_000);
      return { ...entry, row };
    });
}

export function TimelineView({
  view,
  now,
  selectedRun,
  onSelectRun,
}: {
  readonly view: MissionFeedView;
  readonly now: number;
  readonly selectedRun: string | null;
  readonly onSelectRun: (runId: string) => void;
}) {
  const [zoomId, setZoomId] = useState<ZoomId>("24h");
  const zoom = ZOOMS.find((entry) => entry.id === zoomId)!;
  const from = now - zoom.past;
  const to = now + zoom.ahead;
  const span = to - from;
  const pct = (time: number) => `${((time - from) / span) * 100}%`;
  const [scrubAt, setScrubAt] = useState<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const lanes = MACHINES.map((machine) => ({
    machine,
    placed: packRuns(
      view.runs.filter((run) => run.machine === machine),
      now,
      from,
    ),
    ahead: view.scheduled.filter(
      (entry) => entry.machine === machine && Date.parse(entry.at) <= to,
    ),
  }));
  const stepMs = zoom.tickHours * 3_600_000;
  const ticks: number[] = [];
  for (let time = Math.ceil(from / stepMs) * stepMs; time < to; time += stepMs) ticks.push(time);
  const nearNow = (tick: number) =>
    Math.abs(tick - now) < span * 0.035 || tick - from < span * 0.03 || to - tick < span * 0.03;

  const scrubFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const box = trackRef.current?.getBoundingClientRect();
    if (!box) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    setScrubAt(from + ratio * span);
  };
  const onScrubKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = scrubAt ?? now;
    const moves: Record<string, number> = {
      ArrowLeft: -span / 96,
      ArrowRight: span / 96,
      PageUp: -span / 24,
      PageDown: span / 24,
    };
    const delta = moves[event.key];
    if (delta !== undefined) {
      event.preventDefault();
      setScrubAt(Math.min(to, Math.max(from, at + delta)));
    } else if (event.key === "Home" || event.key === "Escape") {
      event.preventDefault();
      setScrubAt(null);
    }
  };
  const playhead = scrubAt ?? now;
  const activeAtPlayhead = view.runs.filter((run) => {
    const start = Date.parse(run.startedAt);
    const end = run.finishedAt ? Date.parse(run.finishedAt) : now;
    return start <= playhead && end >= playhead;
  });

  return (
    <div className="wh-timeline">
      <div className="wh-timeline-scale">
        <div className="wh-timeline-gutter wh-zoom" role="group" aria-label="Zoom">
          {ZOOMS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={entry.id === zoomId}
              onClick={() => {
                setZoomId(entry.id);
                setScrubAt(null);
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <div className="wh-timeline-ticks" aria-hidden="true">
          {ticks
            .filter((tick) => !nearNow(tick))
            .map((tick) => (
              <span key={tick} style={{ left: pct(tick) }}>
                {formatClock(new Date(tick).toISOString())}
              </span>
            ))}
        </div>
      </div>
      <div className="wh-timeline-body">
        {lanes.map(({ machine, placed, ahead }) => (
          <Lane
            key={machine}
            machine={machine}
            placed={placed}
            ahead={ahead}
            pct={pct}
            span={span}
            selectedRun={selectedRun}
            onSelectRun={onSelectRun}
            playhead={scrubAt}
          />
        ))}
        <div
          ref={trackRef}
          className="wh-timeline-overlay"
          role="slider"
          tabIndex={0}
          aria-label="Scrub the last 24 hours"
          aria-valuemin={from}
          aria-valuemax={to}
          aria-valuenow={Math.round(playhead)}
          aria-valuetext={`${formatClock(new Date(playhead).toISOString())}, ${activeAtPlayhead.length} running`}
          onKeyDown={onScrubKey}
        >
          {ticks.map((tick) => (
            <span key={tick} className="wh-timeline-grid" style={{ left: pct(tick) }} />
          ))}
          <span className="wh-timeline-now" style={{ left: pct(now) }}>
            <span>Now</span>
          </span>
          <div
            className="wh-timeline-handle-zone"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              scrubFromPointer(event);
            }}
            onPointerMove={(event) => {
              if (event.buttons === 1) scrubFromPointer(event);
            }}
          />
          {scrubAt !== null ? (
            <span className="wh-timeline-playhead" style={{ left: pct(scrubAt) }}>
              <span>{formatClock(new Date(scrubAt).toISOString())}</span>
            </span>
          ) : null}
        </div>
      </div>
      <p className="wh-timeline-readout">
        {scrubAt === null ? (
          <>{activeAtPlayhead.length} running now</>
        ) : (
          <>
            At {formatClock(new Date(scrubAt).toISOString())}:{" "}
            {activeAtPlayhead.length === 0
              ? "nothing running."
              : activeAtPlayhead
                  .map((run) => `${run.title} (${MACHINE_LABEL[run.machine]})`)
                  .join(", ")}
          </>
        )}
      </p>
    </div>
  );
}

function Lane({
  machine,
  placed,
  ahead,
  pct,
  span,
  selectedRun,
  onSelectRun,
  playhead,
}: {
  readonly machine: WheelhouseMachine;
  readonly placed: ReadonlyArray<PlacedRun>;
  readonly ahead: ReadonlyArray<MissionScheduled>;
  readonly pct: (time: number) => string;
  readonly span: number;
  readonly selectedRun: string | null;
  readonly onSelectRun: (runId: string) => void;
  readonly playhead: number | null;
}) {
  const rows = Math.max(1, ...placed.map((entry) => entry.row + 1), ahead.length ? 1 : 0);
  return (
    <section
      className="wh-lane"
      aria-label={MACHINE_LABEL[machine]}
      style={{ "--rows": rows } as CSSProperties}
    >
      <h3 className="wh-timeline-gutter">{MACHINE_LABEL[machine]}</h3>
      <div className="wh-lane-track">
        {placed.map(({ run, row, start, end }) => {
          const active = playhead !== null && start <= playhead && end >= playhead;
          return (
            <button
              key={run.runId}
              data-run-id={run.runId}
              type="button"
              className={cn(
                "wh-bar",
                `is-${STATE_TONE[run.state]}`,
                run.finishedAt === null && "is-open",
                run.preludeChanged && "has-prelude-mark",
                run.runId === selectedRun && "is-selected",
                playhead !== null && !active && "is-dim",
              )}
              style={{
                left: pct(start),
                width: `max(6px, ${((end - start) / span) * 100}%)`,
                top: `calc(${row} * var(--bar-pitch))`,
              }}
              onClick={() => onSelectRun(run.runId)}
              aria-label={`${run.title}, ${formatClock(run.startedAt)}${run.finishedAt ? ` to ${formatClock(run.finishedAt)}` : ", still running"}`}
            >
              <span>{run.title}</span>
            </button>
          );
        })}
        {ahead.map((entry) => (
          <span
            key={entry.id}
            className={cn("wh-bar is-ahead", `is-${entry.kind}`)}
            style={{
              left: pct(Date.parse(entry.at)),
              width: `${(SCHEDULED_SPAN_MS / span) * 100}%`,
              top: 0,
            }}
            role="img"
            aria-label={`${entry.title} at ${formatClock(entry.at)}`}
          >
            <span>{entry.title}</span>
          </span>
        ))}
      </div>
    </section>
  );
}
