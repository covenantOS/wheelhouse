/* oxlint-disable shadcn/no-unknown-classes -- Prototype classes are defined in prototypes.css. */
import { Check, Circle } from "lucide-react";

import { Shimmer } from "../primitives/Shimmer";

interface PlanStep {
  readonly label: string;
  readonly state: "done" | "doing" | "next" | "asks";
  readonly proof?: string;
  readonly sources?: readonly { readonly field: string; readonly from: string }[];
}

const STEPS: readonly PlanStep[] = [
  { label: "Open harborlineelectric.com", state: "done", proof: "Page loaded, quote form found" },
  {
    label: "Read the new lead in #harbor-line-electric",
    state: "done",
    proof: "Dana Whitfield, (727) 555-0188",
  },
  {
    label: "Fill the quote form",
    state: "doing",
    sources: [
      { field: "Name", from: "Tempo" },
      { field: "Phone", from: "Tempo" },
      { field: "Request", from: "Tempo" },
    ],
  },
  { label: "Submit the form", state: "asks", proof: "First submit on this site" },
  { label: "Log 15 min to HLE-0142 in Flow", state: "next" },
];

export function RunChecklist() {
  return (
    <ol className="whp-plan">
      {STEPS.map((step) => (
        <li key={step.label} className={`whp-step is-${step.state}`}>
          <span className="whp-step-icon" aria-hidden="true">
            {step.state === "done" ? (
              <Check />
            ) : step.state === "doing" ? (
              <span className="whp-step-live" />
            ) : (
              <Circle />
            )}
          </span>
          <div className="whp-step-body">
            {step.state === "doing" ? <Shimmer>{step.label}</Shimmer> : <span>{step.label}</span>}
            {step.proof ? <small>{step.proof}</small> : null}
            {step.sources ? (
              <div className="whp-sources">
                {step.sources.map((source) => (
                  <span key={source.field} className="whp-source">
                    {source.field}
                    <em>from {source.from}</em>
                  </span>
                ))}
              </div>
            ) : null}
            {step.state === "asks" ? <span className="whp-asks">Will ask you</span> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function ThreadSample() {
  return (
    <div className="whp-thread">
      <div className="whp-msg is-you">
        Put the new Harbor Line lead from Tempo into their quote form and book the visit.
      </div>
      <div className="whp-msg">
        Found Dana Whitfield in #harbor-line-electric: EV charger in the garage, (727) 555-0188.
        Filling the quote form now. Submitting will ask you first, since it is the first submit on
        this site.
      </div>
    </div>
  );
}
