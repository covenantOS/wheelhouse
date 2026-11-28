/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import type { MissionWorker, RunReceipt } from "@t3tools/contracts";
import {
  CheckIcon,
  CircleDotIcon,
  PauseIcon,
  PlayIcon,
  SkipForwardIcon,
  StepForwardIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import type { MissionFeedView, MissionRunBar, MissionStepView } from "../feed/feedSchema";
import {
  MACHINE_LABEL,
  STATE_TONE,
  cacheVerdict,
  formatCost,
  formatPercent,
  measuredHitRate,
  runCeiling,
  usageCeiling,
} from "../feed/model";
import { Thumb } from "./Thumb";

export type DebugCommand = "pause" | "step" | "resume" | "skip";

const DEBUG_BUTTONS = [
  { command: "pause", label: "Pause before the next action", Icon: PauseIcon },
  { command: "step", label: "Run one action", Icon: StepForwardIcon },
  { command: "skip", label: "Skip the next action", Icon: SkipForwardIcon },
  { command: "resume", label: "Resume", Icon: PlayIcon },
] as const satisfies ReadonlyArray<{ command: DebugCommand; label: string; Icon: unknown }>;

export interface RunActions {
  readonly debug?: (runId: string, command: DebugCommand) => void;
  readonly undo?: (stepId: string, runId?: string) => void;
  readonly makeReplay?: (runId: string) => void;
}

const STATE_WORD: Record<MissionRunBar["state"], string> = {
  working: "Running",
  "waiting-on-human": "Waiting on you",
  snoozed: "Snoozed",
  "rate-limited": "Rate limited",
  blocked: "Blocked",
  finished: "Finished",
  failed: "Failed",
  stopped: "Stopped",
};

function duration(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function offset(step: MissionStepView, run: MissionRunBar) {
  const seconds = Math.max(0, Math.round((Date.parse(step.at) - Date.parse(run.startedAt)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function RunDetail({
  view,
  run,
  worker,
  now,
  actions = {},
}: {
  readonly view: MissionFeedView;
  readonly run: MissionRunBar;
  readonly worker: MissionWorker | null;
  readonly now: number;
  readonly actions?: RunActions;
}) {
  const steps = view.steps.filter((step) => step.runId === run.runId);
  const receipt = view.receipts.find((entry) => entry.runId === run.runId) ?? null;
  const [cursor, setCursor] = useState<number | null>(null);
  const [compare, setCompare] = useState(0.5);
  const at = cursor ?? Math.max(0, steps.length - 1);
  const current = steps[at] ?? null;
  const usage = worker?.usage ?? receipt?.usage ?? [];
  const measured = measuredHitRate(usage);
  const ceiling = runCeiling(run) ?? usageCeiling(usage);
  const verdict = cacheVerdict(measured, ceiling, run.preludeChanged);
  const live =
    run.state === "working" || run.state === "waiting-on-human" || run.state === "blocked";
  const debug = live && worker?.machine !== "cloud" ? actions.debug : undefined;
  const elapsed = (run.finishedAt ? Date.parse(run.finishedAt) : now) - Date.parse(run.startedAt);

  const onScrubKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setCursor(event.key === "Home" ? 0 : steps.length - 1);
    }
  };

  const onCompare = (event: PointerEvent<HTMLDivElement>) => {
    if (event.buttons !== 1 && event.type !== "pointerdown") return;
    const box = event.currentTarget.getBoundingClientRect();
    setCompare(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
  };

  return (
    <section className="wh-run" aria-label={`Run: ${run.title}`}>
      <header className="wh-run-head">
        <div className="wh-run-title">
          <h3>{run.title}</h3>
          <p>
            <span className={cn("wh-tone-chip", `is-${STATE_TONE[run.state]}`)}>
              {STATE_WORD[run.state]}
            </span>
            <span>{MACHINE_LABEL[run.machine]}</span>
            <span>{duration(elapsed)}</span>
            {run.costUsd !== null ? <span>{formatCost(run.costUsd)}</span> : null}
            {measured !== null ? (
              <span className={cn("wh-cache-inline", `is-${verdict}`)}>
                Cache {formatPercent(measured)}
                {ceiling !== null ? ` of ${formatPercent(ceiling)}` : ""}
              </span>
            ) : null}
            {run.preludeChanged ? (
              <span className="wh-tone-chip is-red">Prelude changed</span>
            ) : null}
          </p>
        </div>
        <div className="wh-debug" role="group" aria-label="Debugger">
          {DEBUG_BUTTONS.map(({ command, label, Icon }) => (
            <Tooltip key={command}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    disabled={!debug}
                    aria-label={label}
                    onClick={() => debug?.(run.runId, command)}
                  >
                    <Icon aria-hidden="true" />
                  </button>
                }
              />
              <TooltipPopup>
                {debug ? label : "Only for a run in progress on a linked machine"}
              </TooltipPopup>
            </Tooltip>
          ))}
        </div>
      </header>

      {steps.length > 0 ? (
        <>
          <div
            className="wh-run-compare"
            style={{ "--compare": `${compare * 100}%` } as CSSProperties}
            onPointerDown={onCompare}
            onPointerMove={onCompare}
          >
            <Thumb
              path={current?.afterThumbnail ?? null}
              label={`After step ${at + 1}`}
              className="wh-run-frame"
            />
            <Thumb
              path={current?.beforeThumbnail ?? null}
              label={`Before step ${at + 1}`}
              className="wh-run-frame is-before"
            />
            <span className="wh-run-compare-handle" aria-hidden="true" />
            <span className="wh-run-compare-tag is-before">Before</span>
            <span className="wh-run-compare-tag is-after">After</span>
          </div>
          <div className="wh-scrub">
            <label className="sr-only" htmlFor={`scrub-${run.runId}`}>
              Step
            </label>
            <input
              id={`scrub-${run.runId}`}
              type="range"
              min={0}
              max={Math.max(0, steps.length - 1)}
              step={1}
              value={at}
              onChange={(event) => setCursor(Number(event.target.value))}
              onKeyDown={onScrubKey}
              aria-valuetext={current ? `Step ${at + 1}: ${current.title}` : undefined}
            />
            <ol className="wh-scrub-ticks" aria-hidden="true">
              {steps.map((step) => (
                <li
                  key={step.index}
                  className={cn(`is-${step.status}`, step.index === at && "is-current")}
                />
              ))}
            </ol>
          </div>
          <ol className="wh-steps">
            {steps.map((step, index) => (
              <li key={step.index}>
                <button
                  type="button"
                  className={cn("wh-step", `is-${step.status}`)}
                  aria-current={index === at ? "step" : undefined}
                  onClick={() => setCursor(index)}
                >
                  <span className="wh-step-mark" aria-hidden="true">
                    {step.status === "done" ? (
                      <CheckIcon />
                    ) : step.status === "failed" ? (
                      <XIcon />
                    ) : step.status === "running" ? (
                      <CircleDotIcon />
                    ) : null}
                  </span>
                  <span className="wh-step-index">{index + 1}</span>
                  <span className="wh-step-title">{step.title}</span>
                  <span className="wh-step-time">{offset(step, run)}</span>
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="wh-run-empty">No steps recorded for this run.</p>
      )}

      {receipt ? <Receipt receipt={receipt} actions={actions} /> : null}
    </section>
  );
}

function Receipt({
  receipt,
  actions,
}: {
  readonly receipt: RunReceipt;
  readonly actions: RunActions;
}) {
  const cost = receipt.usage.reduce((sum, entry) => sum + entry.inputTokens, 0);
  const measured = measuredHitRate(receipt.usage);
  return (
    <section className="wh-receipt" aria-label="Receipt">
      <h4>Receipt</h4>
      <ul className="wh-receipt-writes">
        {receipt.writes.map((write) => (
          <li key={write.stepId}>
            <span>{write.summary}</span>
            {write.undoable ? (
              <button
                type="button"
                disabled={!actions.undo}
                onClick={() => actions.undo?.(write.stepId, receipt.runId)}
              >
                <Undo2Icon aria-hidden="true" />
                Undo
              </button>
            ) : (
              <span className="wh-receipt-final">Can't undo</span>
            )}
          </li>
        ))}
      </ul>
      <dl className="wh-receipt-facts">
        <div>
          <dt>Checks</dt>
          <dd>
            {receipt.verification.passed} passed
            {receipt.verification.failed ? `, ${receipt.verification.failed} failed` : ""}
            {receipt.verification.unchecked ? `, ${receipt.verification.unchecked} unchecked` : ""}
          </dd>
        </div>
        <div>
          <dt>Took</dt>
          <dd>{duration(receipt.durationMs)}</dd>
        </div>
        <div>
          <dt>Input</dt>
          <dd>{cost.toLocaleString()} tokens</dd>
        </div>
        {measured !== null ? (
          <div>
            <dt>Cache</dt>
            <dd>{formatPercent(measured)}</dd>
          </div>
        ) : null}
      </dl>
      {receipt.canMakeReplay ? (
        <button
          type="button"
          className="wh-button"
          disabled={!actions.makeReplay}
          onClick={() => actions.makeReplay?.(receipt.runId)}
        >
          Save as replay
        </button>
      ) : null}
    </section>
  );
}
