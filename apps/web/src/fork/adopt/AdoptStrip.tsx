/* oxlint-disable shadcn/no-unknown-classes -- Bring-over classes are defined in adopt.css. */
import { useEffect, useState } from "react";

import { completeOnboarding } from "~/onboarding/firstRun";
import { refreshAdopt, runAdopt, useAdopt } from "./client";
import { adoptedSummary } from "./model";

import "../design/tokens.css";
import "../design/design.css";
import "./adopt.css";

let firstRunStarted = false;

const adoptOnFirstRun = async () => {
  if (firstRunStarted) return;
  firstRunStarted = true;
  const status = await refreshAdopt();
  if (status === null || !status.firstRunPending) return;
  const result = await runAdopt();
  if (result !== null) await completeOnboarding().catch(() => undefined);
};

export function AdoptStrip() {
  const { result } = useAdopt();
  const [closed, setClosed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the one-time adoption of T3 Code's setup when the first window opens
  useEffect(() => {
    void adoptOnFirstRun();
  }, []);

  if (closed || result === null) return null;
  return (
    <div className="whad-strip" role="status">
      <span className="whad-strip-text">{adoptedSummary(result)}</span>
      <button
        type="button"
        className="whad-button"
        data-quiet="true"
        onClick={() => setClosed(true)}
      >
        Dismiss
      </button>
    </div>
  );
}
