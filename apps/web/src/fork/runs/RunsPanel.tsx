/* oxlint-disable shadcn/no-unknown-classes -- Run drawer classes are defined in runs.css. */
import { CheckIcon, CircleDotIcon, ScrollTextIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { AgentRunId, RunSummary } from "@t3tools/contracts";
import type { ForkSlotProps } from "../slots";

import { Surface } from "../design/primitives/Surface";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { createRunActions, draftSop, fetchRun, fetchRuns, type RunDetailResponse } from "./client";

export function RunsPanel({
  fixture,
  initialOpen = false,
}: ForkSlotProps & {
  readonly fixture?: RunDetailResponse;
  readonly initialOpen?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [runs, setRuns] = useState<ReadonlyArray<RunSummary>>(fixture ? [fixture.summary] : []);
  const [selected, setSelected] = useState<AgentRunId | null>(fixture?.summary.runId ?? null);
  const [detail, setDetail] = useState<RunDetailResponse | null>(fixture ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const actions = createRunActions(setNotice);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch the server run list when the drawer opens
  useEffect(() => {
    if (fixture || !open) return;
    let live = true;
    void fetchRuns().then(
      (next) => {
        if (!live) return;
        setRuns(next);
        setSelected((current) => current ?? next[0]?.runId ?? null);
      },
      () => {
        if (live) setNotice("Runs are unavailable.");
      },
    );
    return () => {
      live = false;
    };
  }, [fixture, open]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the selected server run and invalidate stale responses
  useEffect(() => {
    if (fixture || !open || !selected) return;
    let live = true;
    void fetchRun(selected).then(
      (next) => {
        if (live) setDetail(next);
      },
      () => {
        if (live) setNotice("This run could not be loaded.");
      },
    );
    return () => {
      live = false;
    };
  }, [fixture, open, selected]);

  const receipt = detail?.receipt ?? null;
  const usage = receipt?.usage ?? [];
  const input = usage.reduce((sum, entry) => sum + entry.inputTokens, 0);
  const cached = usage.reduce((sum, entry) => sum + entry.cachedInputTokens, 0);
  const working = detail?.summary.state === "working" || detail?.summary.state === "blocked";

  return (
    <Surface level="page" className={cn("wh-runs-panel", open && "is-open")}>
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary aria-label={`Runs${runs.length ? `, ${runs.length} recorded` : ""}`}>
          <ScrollTextIcon aria-hidden="true" />
          <span>Runs</span>
          {runs.length > 0 ? <span className="wh-runs-count">{runs.length}</span> : null}
        </summary>
        {open ? (
          <div className="wh-runs-body">
            {runs.length > 1 ? (
              <div className="wh-runs-list" aria-label="Recorded runs">
                {runs.map((run) => (
                  <button
                    type="button"
                    key={run.runId}
                    className={cn("wh-runs-choice", selected === run.runId && "is-selected")}
                    onClick={() => setSelected(run.runId)}
                  >
                    <span>{run.title}</span>
                    <span>{run.stepCount} steps</span>
                  </button>
                ))}
              </div>
            ) : null}
            {detail ? (
              <>
                <header className="wh-runs-detail-head">
                  <div>
                    <h2>{detail.summary.title}</h2>
                    <p>
                      {detail.summary.state}
                      {detail.summary.machine ? ` · ${detail.summary.machine}` : ""}
                    </p>
                  </div>
                  {working ? (
                    <div className="wh-runs-debug" role="group" aria-label="Run debugger">
                      <button
                        type="button"
                        onClick={() => actions.debug?.(detail.summary.runId, "pause")}
                      >
                        Pause
                      </button>
                      <button
                        type="button"
                        onClick={() => actions.debug?.(detail.summary.runId, "step")}
                      >
                        Step
                      </button>
                      <button
                        type="button"
                        onClick={() => actions.debug?.(detail.summary.runId, "resume")}
                      >
                        Resume
                      </button>
                    </div>
                  ) : null}
                </header>
                <ol className="wh-runs-plan" aria-label="Run plan">
                  {detail.summary.plan.map((step) => (
                    <li key={step.index} className={`is-${step.status}`}>
                      <span aria-hidden="true">
                        {step.status === "done" ? (
                          <CheckIcon />
                        ) : step.status === "failed" ? (
                          <XIcon />
                        ) : (
                          <CircleDotIcon />
                        )}
                      </span>
                      <span>{step.title}</span>
                      <span>{step.verification}</span>
                    </li>
                  ))}
                </ol>
                {receipt ? (
                  <section className="wh-runs-receipt" aria-label="Run receipt">
                    <dl>
                      <div>
                        <dt>Checks</dt>
                        <dd>{receipt.verification.passed} passed</dd>
                      </div>
                      <div>
                        <dt>Writes</dt>
                        <dd>{receipt.writes.length}</dd>
                      </div>
                      <div>
                        <dt>Undo</dt>
                        <dd>{receipt.writes.filter((write) => write.undoable).length} available</dd>
                      </div>
                      <div>
                        <dt>Input</dt>
                        <dd>{input.toLocaleString()} tokens</dd>
                      </div>
                      <div>
                        <dt>Cache hit</dt>
                        <dd>
                          {input ? `${Math.round((cached / input) * 100)}%` : "No model calls"}
                        </dd>
                      </div>
                      <div>
                        <dt>Cost</dt>
                        <dd>
                          {usage.every((entry) => entry.providerInstanceId === "pi")
                            ? "$0.00 included"
                            : "Usage only"}
                        </dd>
                      </div>
                    </dl>
                    <ul>
                      {receipt.writes.map((write) => (
                        <li key={write.stepId}>
                          <span>{write.summary}</span>
                          {write.undoable ? (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    aria-label={`Undo ${write.summary}`}
                                    onClick={() => actions.undo?.(write.stepId, receipt.runId)}
                                  >
                                    Undo
                                  </button>
                                }
                              />
                              <TooltipPopup>
                                Restore this write where the run has an inverse
                              </TooltipPopup>
                            </Tooltip>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    <div className="wh-runs-actions">
                      <button
                        type="button"
                        disabled={!receipt.canMakeReplay}
                        onClick={() => actions.makeReplay?.(receipt.runId)}
                      >
                        Save replay
                      </button>
                      {receipt.canMakeSop ? (
                        <button
                          type="button"
                          onClick={() => {
                            void draftSop(receipt.runId).then(
                              () => setNotice("Flow SOP draft created"),
                              () => setNotice("The SOP draft could not be created."),
                            );
                          }}
                        >
                          Draft Flow SOP
                        </button>
                      ) : null}
                    </div>
                  </section>
                ) : null}
              </>
            ) : (
              <p className="wh-runs-empty">No run selected.</p>
            )}
            {notice ? (
              <p className="wh-runs-notice" role="status">
                {notice}
              </p>
            ) : null}
          </div>
        ) : null}
      </details>
    </Surface>
  );
}
