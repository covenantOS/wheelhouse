/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in approvals.css. */
import { Check, ChevronDown, Pause, Play, SkipForward, Square, StepForward } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import type { ApprovalRequest, ApprovalWindowKind, SpeedMode } from "@t3tools/contracts";

import { DURATION } from "../design/motion";
import type { ForkItemSlotProps, ForkSlotProps } from "../slots";
import { Stamp } from "../design/primitives/Stamp";
import { defaultAgentBridge, useAgentActivity } from "../browser/agents/agentActivityStore";
import { useApprovals, type GhostFrame } from "./client";
import {
  DEMO_APPROVAL_REQUESTS,
  activeMode,
  approvalCard,
  type ApprovalCard,
  type ApprovalMode,
} from "./model";

const MODE_COPY: Record<ApprovalMode, string> = {
  ask: "Agents ask before submitting forms on a new site.",
  everything:
    "Reading, browsing, typing and form submits run without asking until midnight. Payments and messages to people still ask.",
  yolo: "Also covers publishing, deletes and account changes. Payments still ask. Customer messages still need approval.",
};

const scopeCopy = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export interface ApprovalsSheetProps {
  readonly requests: ReadonlyArray<ApprovalRequest>;
  readonly mode: ApprovalMode;
  readonly stamped?:
    | { readonly id: string; readonly denied: boolean; readonly at: number }
    | string
    | null;
  readonly torn?: readonly string[];
  readonly onAnswer?: (
    id: string,
    verdict: "approve" | "deny",
    window: "once" | ApprovalWindowKind,
  ) => void;
  readonly onModeChange?: (mode: ApprovalMode) => void;
  readonly speed?: SpeedMode;
  readonly onSpeed?: (speed: SpeedMode) => void;
  readonly onControl?: (name: string, input?: unknown) => void;
  readonly agentNames?: ReadonlyMap<string, string>;
}

const NO_AGENT_NAMES: ReadonlyMap<string, string> = new Map();

function ApprovalsSheet({
  requests,
  mode,
  stamped = null,
  torn = [],
  onAnswer,
  onModeChange,
  speed = "normal",
  onSpeed,
  onControl,
  agentNames = NO_AGENT_NAMES,
}: ApprovalsSheetProps) {
  const cards = requests.map((request) => approvalCard(request, agentNames));
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [windows, setWindows] = useState<Record<string, ApprovalWindowKind>>({});
  const [editing, setEditing] = useState(false);
  const [args, setArgs] = useState("{}");
  const runKey =
    typeof requests[0]?.action.runId === "string"
      ? requests[0].action.runId
      : (requests[0]?.action.agent ?? "");
  const stampedId = typeof stamped === "string" ? stamped : (stamped?.id ?? null);
  const denied = typeof stamped === "object" && stamped !== null ? stamped.denied : false;
  const stampDetail =
    typeof stamped === "object" && stamped !== null
      ? `Will, ${scopeCopy.format(stamped.at)}`
      : "Will";
  const selected = new Set([...chosen].filter((id) => cards.some((card) => card.id === id)));
  const answer = (
    card: ApprovalCard,
    verdict: "approve" | "deny",
    window: "once" | ApprovalWindowKind = "once",
  ) => onAnswer?.(card.id, verdict, window);
  return (
    <section
      className="whp-sheet wha-sheet wh-surface wh-surface--sheet is-translucent"
      aria-label="Waiting on you"
    >
      <header className="whp-sheet-head">
        <h2>
          Waiting on you <span className="whp-count">{cards.length}</span>
        </h2>
        <ModeSwitch mode={mode} onChange={onModeChange} />
      </header>
      <p className="whp-scope">{MODE_COPY[mode]}</p>
      {cards.length > 1 ? (
        <div className="wha-review-tools">
          <label>
            <input
              type="checkbox"
              checked={cards.length > 0 && selected.size === cards.length}
              onChange={() =>
                setChosen(
                  selected.size === cards.length
                    ? new Set()
                    : new Set(cards.map((card) => card.id)),
                )
              }
            />
            Review {cards.length} together
          </label>
          <button
            type="button"
            className="whp-btn is-primary"
            disabled={selected.size === 0}
            onClick={() =>
              cards
                .filter((card) => selected.has(card.id))
                .forEach((card) => answer(card, "approve"))
            }
          >
            <Check aria-hidden="true" /> Approve {selected.size || "selected"}
          </button>
        </div>
      ) : null}
      <ol className="whp-requests" aria-label="Approval requests">
        {cards.map((card) => {
          const offeredWindows = card.request.offeredWindows;
          const selectedWindow = offeredWindows.includes(windows[card.id] ?? "hour")
            ? (windows[card.id] ?? "hour")
            : (offeredWindows[0] ?? "hour");
          return (
            <li
              key={card.id}
              className={`whp-request is-${card.risk}${torn.includes(card.id) ? " is-torn" : ""}`}
              data-request={card.id}
            >
              <div className="whp-request-top">
                <span className={`whp-risk is-${card.risk}`}>{card.riskLabel}</span>
                <span className="wh-serial">{card.serial}</span>
              </div>
              <div className="wha-card-select">
                {cards.length > 1 ? (
                  <input
                    type="checkbox"
                    aria-label={`Select ${card.title}`}
                    checked={selected.has(card.id)}
                    onChange={() =>
                      setChosen((current) => {
                        const next = new Set(current);
                        if (next.has(card.id)) next.delete(card.id);
                        else next.add(card.id);
                        return next;
                      })
                    }
                  />
                ) : null}
                <strong className="whp-request-title">{card.title}</strong>
              </div>
              <span className="whp-request-meta">
                {card.agent}, {card.site}
              </span>
              {card.recipients.length > 0 ? (
                <p className="whp-recipients">To {card.recipients.join(", ")}</p>
              ) : null}
              {card.body ? (
                <blockquote className={card.risk === "money" ? "whp-quote is-dialog" : "whp-quote"}>
                  {card.body}
                </blockquote>
              ) : null}
              {card.amount ? (
                <div className="whp-amount">
                  {card.amount.from ? <s>{card.amount.from}</s> : null}
                  <span>{card.amount.to}</span>
                  <small>{card.amount.unit}</small>
                </div>
              ) : null}
              {card.risk === "money" ? (
                <p className="wha-once">This approval covers only this payment.</p>
              ) : null}
              <div className="whp-actions">
                <button
                  type="button"
                  className="whp-btn is-quiet"
                  onClick={() => answer(card, "deny")}
                >
                  Deny
                </button>
                {card.risk === "people" ? (
                  <>
                    <button
                      type="button"
                      className="whp-btn"
                      onClick={() => setEditing((value) => !value)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="whp-btn is-primary"
                      onClick={() => answer(card, "approve")}
                    >
                      Send reply
                    </button>
                  </>
                ) : card.risk === "money" ? (
                  <button
                    type="button"
                    className="whp-btn is-primary"
                    onClick={() => answer(card, "approve")}
                  >
                    Approve {card.approveAmount ?? "once"}
                  </button>
                ) : offeredWindows.length === 0 ? (
                  <button
                    type="button"
                    className="whp-btn is-primary"
                    onClick={() => answer(card, "approve")}
                  >
                    Approve once
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="whp-btn"
                      onClick={() => answer(card, "approve")}
                    >
                      Allow once
                    </button>
                    <span className="whp-split-btn">
                      <button
                        type="button"
                        className="whp-btn is-primary"
                        onClick={() => answer(card, "approve", selectedWindow)}
                      >
                        {windowLabel(selectedWindow)}
                      </button>
                      <select
                        className="wha-window"
                        aria-label={`Time window for ${card.title}`}
                        value={selectedWindow}
                        onChange={(event) =>
                          setWindows((current) => ({
                            ...current,
                            [card.id]: event.target.value as ApprovalWindowKind,
                          }))
                        }
                      >
                        {offeredWindows.map((offered) => (
                          <option key={offered} value={offered}>
                            {windowOptionLabel(offered)}
                          </option>
                        ))}
                      </select>
                      <ChevronDown aria-hidden="true" />
                    </span>
                  </>
                )}
              </div>
              {stampedId === card.id ? (
                <Stamp
                  kind={denied ? "void" : "approved"}
                  seed={card.id}
                  detail={stampDetail}
                  className="whp-request-stamp"
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      <DebuggerControls
        speed={speed}
        runKey={runKey}
        editing={editing}
        args={args}
        onArgs={setArgs}
        onEdit={() => setEditing((value) => !value)}
        onSpeed={onSpeed}
        onControl={onControl}
      />
    </section>
  );
}

function windowLabel(window: ApprovalWindowKind) {
  return window === "hour"
    ? "Allow for 1 hr"
    : window === "day"
      ? "Allow today"
      : window === "run"
        ? "Allow this run"
        : "Always allow";
}

function windowOptionLabel(window: ApprovalWindowKind) {
  return window === "hour"
    ? "For 1 hour"
    : window === "day"
      ? "Today"
      : window === "run"
        ? "This run"
        : "Always";
}

function ModeSwitch({
  mode,
  onChange,
}: {
  readonly mode: ApprovalMode;
  readonly onChange?: ((mode: ApprovalMode) => void) | undefined;
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | null>(null);
  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const holdStart = (event: PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    setHolding(true);
    timer.current = window.setTimeout(() => {
      setHolding(false);
      onChange?.("yolo");
    }, DURATION.yoloHold);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Releases the external hold-to-arm timer when the control unmounts.
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );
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
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onKeyDown={(event) => {
          if (event.key === " " && timer.current === null) {
            setHolding(true);
            timer.current = window.setTimeout(() => onChange?.("yolo"), DURATION.yoloHold);
          }
        }}
        onKeyUp={cancel}
        aria-description={mode === "yolo" ? undefined : "Press and hold to turn on"}
      >
        <span className="whp-hold-fill" aria-hidden="true" />
        <span className="whp-mode-label">YOLO</span>
      </button>
    </div>
  );
}

export function ModeStrip({
  mode,
  onEnd,
  onStopAll,
}: {
  readonly mode: ApprovalMode;
  readonly onEnd?: () => void;
  readonly onStopAll?: () => void;
}) {
  if (mode === "ask") return null;
  return (
    <div className={`whp-strip is-${mode}`} role="status" data-approval-mode={mode}>
      <strong>{mode === "yolo" ? "YOLO is on" : "Allow everything is on"}</strong>
      <span>
        {mode === "everything"
          ? "Customer messages still ask"
          : "Payments still ask; customer messages take one click"}
      </span>
      <button type="button" className="whp-strip-end" onClick={onEnd}>
        End now
      </button>
      <button type="button" className="whp-strip-end wha-stop-all" onClick={onStopAll}>
        <Square aria-hidden="true" /> Stop all
      </button>
    </div>
  );
}

function DebuggerControls({
  speed,
  runKey,
  editing,
  args,
  onArgs,
  onEdit,
  onSpeed,
  onControl,
}: {
  readonly speed: SpeedMode;
  readonly runKey: string;
  readonly editing: boolean;
  readonly args: string;
  readonly onArgs: (args: string) => void;
  readonly onEdit: () => void;
  readonly onSpeed?: ((speed: SpeedMode) => void) | undefined;
  readonly onControl?: ((name: string, input?: unknown) => void) | undefined;
}) {
  return (
    <div className="wha-debugger">
      <div className="wha-debug-row">
        <label>
          Speed
          <select
            value={speed}
            onChange={(event) => onSpeed?.(event.target.value as SpeedMode)}
            aria-label="Action speed"
          >
            {(["lightning", "quick", "normal", "careful", "step"] as const).map((value) => (
              <option key={value} value={value}>
                {value[0]!.toUpperCase() + value.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <span className="wha-debug-state">
          {speed === "step" ? "Debugger ready" : "Agents keep moving"}
        </span>
        <button
          type="button"
          aria-label="Pause run"
          onClick={() => onControl?.("pause", { runKey })}
        >
          <Pause />
        </button>
        <button
          type="button"
          aria-label="Resume run"
          onClick={() => onControl?.("resume", { runKey })}
        >
          <Play />
        </button>
        <button type="button" aria-label="Edit next action" onClick={onEdit}>
          <StepForward />
        </button>
        <button
          type="button"
          aria-label="Skip next action"
          onClick={() => onControl?.("skip", { runKey })}
        >
          <SkipForward />
        </button>
        {speed === "step" ? (
          <button type="button" className="is-next" onClick={() => onControl?.("next", { runKey })}>
            Next
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Stop all agents and grants"
          onClick={() => onControl?.("stop")}
        >
          <Square />
        </button>
      </div>
      {editing ? (
        <form
          className="wha-edit-next"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              const argsRedacted = JSON.parse(args) as Record<string, unknown>;
              onControl?.("next", { runKey, argsRedacted });
            } catch {
              return;
            }
          }}
        >
          <label htmlFor="wha-next-args">Next action arguments</label>
          <textarea
            id="wha-next-args"
            value={args}
            onChange={(event) => onArgs(event.target.value)}
            spellCheck={false}
          />
          <button type="submit" className="whp-btn is-primary">
            Apply and run next
          </button>
        </form>
      ) : null}
    </div>
  );
}

export function GhostPreview({ frame }: { readonly frame: GhostFrame }) {
  return (
    <div
      className={`wha-ghost is-${frame.speed}`}
      role="status"
      style={{
        left: frame.target.x,
        top: frame.target.y,
        width: frame.target.width,
        height: frame.target.height,
      }}
    >
      <span>
        {frame.debugger
          ? "Waiting for Next"
          : frame.speed === "careful"
            ? "Esc to stop this action"
            : "Agent action"}
      </span>
      {frame.target.typedText ? <b>••••••••</b> : null}
    </div>
  );
}

const isConfirm = (request: ApprovalRequest) => request.confirm === true;

function confirmRecipient(request: ApprovalRequest): string {
  const named = request.action.preview?.recipients ?? [];
  if (named.length > 0)
    return named.length > 2 ? `${named[0]} and ${named.length - 1} more` : named.join(" and ");
  return request.recipient === "customer" ? "this customer" : "this recipient";
}

const focusSend = (node: HTMLButtonElement | null) => {
  node?.focus({ preventScroll: true });
};

/**
 * YOLO customer messages (Will, 2026-11-17): one inline "Send to <recipient>?" line per message in
 * the agent strip. Enter or a click sends; several send together. No queue, no windows.
 */
export function ConfirmStrip({
  requests,
  onAnswer,
}: {
  readonly requests: ReadonlyArray<ApprovalRequest>;
  readonly onAnswer: (requestId: string, verdict: "approve" | "deny") => void;
}) {
  const first = requests[0];
  if (first === undefined) return null;
  const rest = requests.length - 1;
  return (
    <div
      className="whp-strip is-yolo wha-confirm"
      role="group"
      aria-label="Customer messages waiting to send"
      data-confirm-count={requests.length}
    >
      <strong>Send to {confirmRecipient(first)}?</strong>
      {first.action.preview?.summary ? (
        <span className="wha-confirm-summary">{first.action.preview.summary}</span>
      ) : null}
      {rest > 0 ? <span className="whp-strip-left">{rest} more waiting</span> : null}
      <button
        key={first.id}
        ref={focusSend}
        type="button"
        className="whp-strip-end wha-confirm-send"
        onClick={() => onAnswer(first.id, "approve")}
      >
        Send
      </button>
      {rest > 0 ? (
        <button
          type="button"
          className="whp-strip-end"
          onClick={() => requests.forEach((request) => onAnswer(request.id, "approve"))}
        >
          Send all {requests.length}
        </button>
      ) : null}
      <button type="button" className="whp-strip-end" onClick={() => onAnswer(first.id, "deny")}>
        Don&apos;t send
      </button>
    </div>
  );
}

/**
 * The approval mode, YOLO's one-click customer messages and the connection state sit in the agent
 * strip above the page card, so they never cover a site's own navigation.
 */
export function ApprovalsStrip(_props: ForkSlotProps) {
  const approvals = useApprovals();
  const mode = activeMode(approvals.state.grants);
  const confirms = approvals.state.pending.filter(isConfirm);
  return (
    <>
      {approvals.offline ? (
        <div className="whp-strip is-ask" role="status">
          Approval connection lost. Reconnecting.
        </div>
      ) : null}
      <ModeStrip
        mode={mode}
        onEnd={() => void approvals.setMode("ask")}
        onStopAll={() => void approvals.control("stop")}
      />
      <ConfirmStrip
        requests={confirms}
        onAnswer={(id, verdict) => void approvals.answer(id, verdict, "once")}
      />
    </>
  );
}

interface ApprovalLayerRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function ApprovalWindowLayer({
  anchor,
  children,
}: {
  readonly anchor: HTMLDivElement;
  readonly children: ReactNode;
}) {
  const [rect, setRect] = useState<ApprovalLayerRect | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The portalled controls follow the live page-card geometry, including chrome motion.
  useLayoutEffect(() => {
    let frame = 0;
    const follow = () => {
      const next = anchor.getBoundingClientRect();
      setRect((current) => {
        if (
          current?.left === next.left &&
          current.top === next.top &&
          current.width === next.width &&
          current.height === next.height
        )
          return current;
        return { left: next.left, top: next.top, width: next.width, height: next.height };
      });
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [anchor]);
  if (rect === null) return null;
  return createPortal(
    <div className="wh wha-window-chrome-layer" style={rect}>
      {children}
    </div>,
    document.body,
  );
}

/** Pending approvals and the ghost preview live in window chrome, above the guest's fixed layer. */
export function ApprovalsOverlay(_props: ForkItemSlotProps) {
  const approvals = useApprovals();
  const mode = activeMode(approvals.state.grants);
  const queued = approvals.state.pending.filter((request) => !isConfirm(request));
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const activity = useAgentActivity(defaultAgentBridge());
  const agentNames = new Map<string, string>();
  for (const lease of activity.leases) {
    const key =
      lease.principal._tag === "OutsideClient"
        ? `client:${lease.principal.clientId}`
        : `thread:${lease.principal.threadId}`;
    agentNames.set(key, lease.display.label);
  }
  return (
    <>
      <div ref={setAnchor} className="wha-overlay-anchor" aria-hidden="true" />
      {anchor !== null && (queued.length > 0 || approvals.ghost !== null) ? (
        <ApprovalWindowLayer anchor={anchor}>
          {queued.length > 0 ? (
            <div className="whp-sheet-layer wha-live-layer">
              <ApprovalsSheet
                requests={queued}
                mode={mode}
                stamped={approvals.stamped}
                torn={approvals.torn}
                speed={approvals.speed}
                onSpeed={(speed) => approvals.setSpeed(speed, queued[0]?.action.runId ?? undefined)}
                onAnswer={(id, verdict, window) => void approvals.answer(id, verdict, window)}
                onModeChange={(next) => void approvals.setMode(next)}
                onControl={(name, input) => void approvals.control(name, input)}
                agentNames={agentNames}
              />
            </div>
          ) : null}
          {approvals.ghost ? <GhostPreview frame={approvals.ghost} /> : null}
        </ApprovalWindowLayer>
      ) : null}
    </>
  );
}

export function ApprovalPreview({
  mode = "ask",
  requests = DEMO_APPROVAL_REQUESTS,
  stamped = null,
  torn = [],
  speed = "normal",
  ghost = null,
}: {
  readonly mode?: ApprovalMode;
  readonly requests?: ReadonlyArray<ApprovalRequest>;
  readonly stamped?:
    | { readonly id: string; readonly denied: boolean; readonly at: number }
    | string
    | null;
  readonly torn?: readonly string[];
  readonly speed?: SpeedMode;
  readonly ghost?: GhostFrame | null;
}) {
  const [currentMode, setCurrentMode] = useState(mode);
  return (
    <>
      <div className="whp-sheet-layer">
        <ApprovalsSheet
          requests={requests}
          mode={currentMode}
          stamped={stamped}
          torn={torn}
          speed={speed}
          onModeChange={setCurrentMode}
        />
      </div>
      {ghost ? <GhostPreview frame={ghost} /> : null}
    </>
  );
}
