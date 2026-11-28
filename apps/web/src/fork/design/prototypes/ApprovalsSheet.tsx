/* oxlint-disable shadcn/no-unknown-classes -- Prototype classes are defined in prototypes.css. */
import { ChevronDown } from "lucide-react";
import { useState, type PointerEvent } from "react";

import { DURATION } from "../motion";
import { Stamp } from "../primitives/Stamp";

export type ApprovalMode = "ask" | "everything" | "yolo";

interface Request {
  readonly id: string;
  readonly serial: string;
  readonly risk: "people" | "submit" | "money";
  readonly title: string;
  readonly agent: string;
  readonly site: string;
  readonly body?: string;
  readonly amount?: { readonly from: string; readonly to: string; readonly unit: string };
}

const REQUESTS: readonly Request[] = [
  {
    id: "req-submit",
    serial: "No. 004127",
    risk: "submit",
    title: "Submit the quote form",
    agent: "Claude Code on Lewis",
    site: "harborlineelectric.com",
  },
  {
    id: "req-reply",
    serial: "No. 004128",
    risk: "people",
    title: "Reply to Anh N.'s review",
    agent: "Keystone Assistant",
    site: "Business profile, Harbor Line Electric",
    body: "Thanks, Anh. You're right that we missed the window, and that's on us. We've added a text when a tech is running late. Glad the work held up.",
  },
  {
    id: "req-pay",
    serial: "No. 004129",
    risk: "money",
    title: "Raise the daily ad budget",
    agent: "Codex",
    site: "Ads, Gulfside Plumbing",
    amount: { from: "$40.00", to: "$55.00", unit: "a day" },
  },
];

const RISK_LABEL = {
  people: "Message to a person",
  submit: "Form submit",
  money: "Spends money",
} as const;

export interface ApprovalsSheetProps {
  readonly mode: ApprovalMode;
  readonly stamped?: string | null;
  readonly torn?: readonly string[];
  readonly onModeChange?: (mode: ApprovalMode) => void;
  readonly onAllow?: (id: string) => void;
}

export function ApprovalsSheet({
  mode,
  stamped = null,
  torn = [],
  onModeChange,
  onAllow,
}: ApprovalsSheetProps) {
  const visible = REQUESTS.filter((request) => !torn.includes(request.id));
  return (
    <section
      className="whp-sheet wh-surface wh-surface--sheet is-translucent"
      aria-label="Waiting on you"
    >
      <header className="whp-sheet-head">
        <h2>
          Waiting on you <span className="whp-count">{visible.length}</span>
        </h2>
        <ModeSwitch mode={mode} onChange={onModeChange} />
      </header>
      <p className="whp-scope">
        {mode === "ask"
          ? "Agents ask before submitting forms on a new site."
          : mode === "everything"
            ? "Reading, browsing, typing and form submits run without asking until midnight. Payments and messages to people still ask."
            : "Also covers publishing, deletes and account changes. Payments still ask."}
      </p>
      <ol className="whp-requests">
        {REQUESTS.map((request) => (
          <li
            key={request.id}
            className={`whp-request is-${request.risk}${torn.includes(request.id) ? " is-torn" : ""}`}
            data-request={request.id}
          >
            <div className="whp-request-top">
              <span className={`whp-risk is-${request.risk}`}>{RISK_LABEL[request.risk]}</span>
              <span className="wh-serial">{request.serial}</span>
            </div>
            <strong className="whp-request-title">{request.title}</strong>
            <span className="whp-request-meta">
              {request.agent}, {request.site}
            </span>
            {request.body ? <blockquote className="whp-quote">{request.body}</blockquote> : null}
            {request.amount ? (
              <div className="whp-amount">
                <s>{request.amount.from}</s>
                <span>{request.amount.to}</span>
                <small>{request.amount.unit}</small>
              </div>
            ) : null}
            <div className="whp-actions">
              <button type="button" className="whp-btn is-quiet">
                Deny
              </button>
              {request.risk === "people" ? (
                <>
                  <button type="button" className="whp-btn">
                    Edit
                  </button>
                  <button
                    type="button"
                    className="whp-btn is-primary"
                    onClick={() => onAllow?.(request.id)}
                  >
                    Send reply
                  </button>
                </>
              ) : request.risk === "money" ? (
                <button
                  type="button"
                  className="whp-btn is-primary"
                  onClick={() => onAllow?.(request.id)}
                >
                  Approve $55.00 a day
                </button>
              ) : (
                <>
                  <button type="button" className="whp-btn" onClick={() => onAllow?.(request.id)}>
                    Allow once
                  </button>
                  <span className="whp-split-btn">
                    <button
                      type="button"
                      className="whp-btn is-primary"
                      onClick={() => onAllow?.(request.id)}
                    >
                      Allow for 1 hr
                    </button>
                    <button
                      type="button"
                      className="whp-btn is-primary is-caret"
                      aria-label="More time windows"
                    >
                      <ChevronDown aria-hidden="true" />
                    </button>
                  </span>
                </>
              )}
            </div>
            {stamped === request.id ? (
              <Stamp
                kind="approved"
                seed={request.id}
                detail="Will, 10:42"
                className="whp-request-stamp"
              />
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

function ModeSwitch({
  mode,
  onChange,
}: {
  readonly mode: ApprovalMode;
  readonly onChange?: ((mode: ApprovalMode) => void) | undefined;
}) {
  const [holding, setHolding] = useState(false);
  const holdStart = (event: PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    setHolding(true);
    const timer = window.setTimeout(() => {
      setHolding(false);
      onChange?.("yolo");
    }, DURATION.yoloHold);
    const release = () => {
      window.clearTimeout(timer);
      setHolding(false);
    };
    event.currentTarget.addEventListener("pointerup", release, { once: true });
    event.currentTarget.addEventListener("pointercancel", release, { once: true });
  };
  return (
    <div className="whp-modes" role="radiogroup" aria-label="Approvals">
      <button
        type="button"
        role="radio"
        aria-checked={mode === "ask"}
        className="whp-mode"
        onClick={() => onChange?.("ask")}
      >
        Ask
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={mode === "everything"}
        className="whp-mode is-everything"
        onClick={() => onChange?.("everything")}
      >
        Allow everything
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={mode === "yolo"}
        className={`whp-mode is-yolo${holding ? " is-holding" : ""}`}
        onPointerDown={mode === "yolo" ? undefined : holdStart}
        aria-description={mode === "yolo" ? undefined : "Press and hold to turn on"}
      >
        <span className="whp-hold-fill" aria-hidden="true" />
        <span className="whp-mode-label">YOLO</span>
      </button>
    </div>
  );
}

export function ModeStrip({ mode }: { readonly mode: ApprovalMode }) {
  if (mode === "ask") return null;
  return (
    <div className={`whp-strip is-${mode}`} role="status">
      <strong>{mode === "yolo" ? "YOLO is on" : "Allow everything is on"}</strong>
      <span>until 12:00 AM</span>
      <span className="whp-num whp-strip-left">6h 14m left</span>
      <button type="button" className="whp-strip-end">
        End now
      </button>
    </div>
  );
}
