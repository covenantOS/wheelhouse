/**
 * Presence routing and phone escalation for `human_ask`.
 *
 * The ask goes to the device Will touched last. A normal ask that nobody answers in 60 s goes to
 * the phone. A high-urgency ask goes there at once. A low-urgency ask waits five times as long,
 * because nothing about a slow question needs a push.
 */
import {
  HUMAN_ASK_PHONE_ESCALATION_MS,
  type HumanAskKind,
  type HumanAskUrgency,
} from "@t3tools/contracts";

/** The devices an ask can land on. */
export type HumanDeviceKind = "browser" | "t3" | "phone";

export interface PresenceEntry {
  readonly device: HumanDeviceKind;
  /** Epoch milliseconds of Will's last input on that device. */
  readonly lastInputAt: number;
}

export type RoutingReason = "phone-escalation" | "presence" | "default-device";

export interface RoutingDecision {
  readonly device: HumanDeviceKind;
  /** True when the phone was the escalation target rather than Will's own last device. */
  readonly escalated: boolean;
  readonly reason: RoutingReason;
  /** How long the ask waited on the first device before the phone takes it. */
  readonly escalateAfterMs: number;
}

/** Presence older than this is history, not "where Will is". */
export const PRESENCE_FRESHNESS_MS = 5 * 60_000;

/** High urgency skips the wait; normal waits a minute; low waits five times that. */
export const escalationDelayMs = (urgency: HumanAskUrgency): number => {
  if (urgency === "high") return 0;
  if (urgency === "normal") return HUMAN_ASK_PHONE_ESCALATION_MS;
  return 5 * HUMAN_ASK_PHONE_ESCALATION_MS;
};

export const escalationAtMs = (askedAtMs: number, urgency: HumanAskUrgency): number =>
  askedAtMs + escalationDelayMs(urgency);

/** The device Will touched most recently inside the freshness window. */
export const freshestDevice = (
  presence: ReadonlyArray<PresenceEntry>,
  nowMs: number,
): PresenceEntry | null => {
  let best: PresenceEntry | null = null;
  for (const entry of presence) {
    if (nowMs - entry.lastInputAt > PRESENCE_FRESHNESS_MS) continue;
    if (best === null || entry.lastInputAt > best.lastInputAt) best = entry;
  }
  return best;
};

/**
 * Where an ask goes. The browser is the fallback: its chip sits on the tab the agent is working
 * in, so an ask with no fresh presence still lands where Will is looking.
 */
export const routeAsk = (input: {
  readonly presence: ReadonlyArray<PresenceEntry>;
  readonly askedAtMs: number;
  readonly nowMs: number;
  readonly urgency: HumanAskUrgency;
}): RoutingDecision => {
  const delay = escalationDelayMs(input.urgency);
  const elapsed = input.nowMs - input.askedAtMs;
  if (input.urgency === "high" || elapsed >= delay) {
    return {
      device: "phone",
      escalated: true,
      reason: "phone-escalation",
      escalateAfterMs: delay,
    };
  }
  const latest = freshestDevice(input.presence, input.nowMs);
  if (latest !== null) {
    return {
      device: latest.device,
      escalated: false,
      reason: "presence",
      escalateAfterMs: delay,
    };
  }
  return { device: "browser", escalated: false, reason: "default-device", escalateAfterMs: delay };
};

/**
 * The default an ask falls back to when nobody answers. Every kind has one, so a timeout is an
 * answer and never a hang.
 */
export const defaultFor = (kind: HumanAskKind): unknown => {
  switch (kind._tag) {
    case "Confirm":
      return false;
    case "Choice": {
      const first = kind.options[0];
      return first === undefined ? null : first.id;
    }
    case "Text":
      return "";
    case "Number":
      return kind.min ?? 0;
    case "PickTab":
    case "PickElement":
    case "PickFile":
      return null;
    case "Form":
      return {};
    case "ApproveBatch":
      return "skip";
    case "Review":
      return null;
    default:
      return null;
  }
};
