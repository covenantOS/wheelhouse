/**
 * Shared plumbing for the lane's tools: ids, the agent key, the origin of a tab the caller holds,
 * the action envelope the pipeline needs, and the job-failure mapping. Nothing here sees a secret
 * value.
 */
import {
  ActionStepId,
  type ActionPreview,
  type AgentAction,
  type JsonValue,
  type PreviewTabId,
  type RiskClass,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { type AgentCaller, AgentControl, callerThreadId } from "../browser/agents/AgentControl.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { SecretJobUnavailable } from "./SecretJobs.ts";

export const randomId = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");
export const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

export const agentKeyOf = (caller: AgentCaller) =>
  caller.principal._tag === "Thread"
    ? (`thread:${caller.principal.threadId}` as const)
    : (`client:${caller.principal.clientId}` as const);

/** The origin of a tab the caller was lent or opened itself; null when it holds no such tab. */
export const tabOriginOf = Effect.fn("secrets.tabOrigin")(function* (
  control: AgentControl["Service"],
  caller: AgentCaller,
  tabId: string,
) {
  const tabs = yield* control.tabs(caller, {});
  const item = tabs.items.find((entry) => entry.tabId === tabId);
  if (item !== undefined) return item.origin ?? null;
  const activity = yield* control.activity;
  const owned = activity.backgroundTabs.find(
    (tab) => tab.tabId === tabId && tab.threadId === callerThreadId(caller.principal),
  );
  return owned?.origin ?? null;
});

export interface ActionSpec {
  readonly caller: AgentCaller;
  readonly toolName: string;
  readonly operation: string;
  readonly tabId: PreviewTabId | null;
  readonly origin: string | null;
  readonly risk: RiskClass;
  readonly reversibility?: AgentAction["reversibility"];
  readonly args: Readonly<Record<string, JsonValue>>;
  readonly preview?: ActionPreview | null;
}

export const buildAction = Effect.fn("secrets.buildAction")(function* (spec: ActionSpec) {
  const now = yield* Clock.currentTimeMillis;
  return {
    stepId: ActionStepId.make(`step_${randomId()}`),
    runId: null,
    agent: agentKeyOf(spec.caller),
    toolName: spec.toolName,
    operation: spec.operation,
    target:
      spec.tabId === null
        ? { _tag: "None" }
        : { _tag: "Tab", tabId: spec.tabId, origin: spec.origin as never },
    risk: spec.risk,
    reversibility: spec.reversibility ?? "reversible",
    argsRedacted: spec.args,
    preview: spec.preview ?? null,
    declaredOrigins: spec.origin === null ? [] : [spec.origin as never],
    requestedAt: iso(now) as never,
  } satisfies AgentAction;
});

/** A desktop that is offline or cancelled becomes an ordinary tool failure. */
export const jobUnavailable = (error: SecretJobUnavailable) =>
  browserToolFailure(
    error.reason === "cancelled" ? "stopped_by_user" : "browser_unavailable",
    error.reason === "cancelled"
      ? "The request was cancelled."
      : "The browser app did not answer. Open Wheelhouse on this computer and try again.",
  );
