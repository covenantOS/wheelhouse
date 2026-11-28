/**
 * The guest side of co-browsing: a guest acts on the granted tab
 * through the action pipeline. The grant, not the guest, decides target and risk class.
 */
import {
  ActionStepId,
  type AgentAction,
  type JsonValue,
  type PreviewAutomationOperation,
  type PreviewTabId,
  type RiskClass,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl, type AgentCaller } from "../browser/agents/AgentControl.ts";
import { MIRROR_PROVIDER_INSTANCE_ID } from "./caller.ts";
import { CoBrowse, type CoBrowseError, type CoBrowseRefusal } from "./CoBrowse.ts";

const iso = (milliseconds: number) => DateTime.formatIso(DateTime.makeUnsafe(milliseconds));
const randomId = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");

/**
 * The risk class an operation runs under. It is the floor for what the operation can do: a click
 * may submit a form, so it counts as a submit, and only the classes the grant names cover it.
 */
const RISK_BY_OPERATION: Readonly<Record<PreviewAutomationOperation, RiskClass>> = {
  status: "read",
  snapshot: "read",
  waitFor: "read",
  recordingStart: "read",
  recordingStop: "read",
  open: "navigate",
  navigate: "navigate",
  click: "submit",
  type: "input",
  press: "input",
  scroll: "input",
  select: "input",
  drag: "input",
  hover: "input",
  upload: "submit",
  evaluate: "input",
  evaluateReadOnly: "read",
  activate: "submit",
  dialog: "input",
  close: "input",
  resize: "input",
  setColorScheme: "input",
};

export type GuestRefusal =
  | CoBrowseRefusal
  | "no-session"
  | "not-your-session"
  | "no-target"
  | "refused";

export interface GuestActionInput {
  /** The co-browsing session the guest opened. */
  readonly sessionId: string;
  /** The authenticated session that opened it. */
  readonly actorSessionId: string;
  readonly operation: PreviewAutomationOperation;
  readonly input: unknown;
}

export type GuestActionOutcome =
  | { readonly _tag: "Ran"; readonly result: unknown }
  | { readonly _tag: "Refused"; readonly reason: GuestRefusal; readonly message: string };

const refusal = (reason: GuestRefusal, message: string): GuestActionOutcome => ({
  _tag: "Refused",
  reason,
  message,
});

/** The tab the grant names. A space grant has no single tab, so it cannot be acted on directly. */
const targetOf = (target: { readonly _tag: string; readonly tabId?: string | undefined }) =>
  target._tag === "Tab" && typeof target.tabId === "string" ? target.tabId : null;

export const guestAction = Effect.fn("human.guestAction")(function* (input: GuestActionInput) {
  const cobrowse = yield* CoBrowse;
  const control = yield* AgentControl;
  const pipeline = yield* ActionPipeline;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const environment = yield* ServerEnvironment.ServerEnvironment;

  const session = yield* cobrowse.session(input.sessionId);
  if (session === null) {
    return refusal("no-session", "That co-browsing session is closed.");
  }
  if (session.sessionId !== input.actorSessionId) {
    return refusal("not-your-session", "That co-browsing session belongs to another sign-in.");
  }

  const riskClass = RISK_BY_OPERATION[input.operation];
  const access = yield* cobrowse.access({
    guest: session.guest,
    target: session.target,
    riskClass,
  });
  if (!access.allowed) {
    return refusal(access.reason, coBrowseMessage(access.reason));
  }

  const tabId = targetOf(session.target);
  if (tabId === null) {
    return refusal("no-target", "This grant covers a space, not one tab. Open a tab in it first.");
  }

  const environmentId = yield* environment.getEnvironmentId;
  const threadId = ThreadId.make(session.threadId);
  const caller: AgentCaller = yield* control.threadCaller(
    { threadId, providerInstanceId: MIRROR_PROVIDER_INSTANCE_ID },
    environmentId,
  );
  const action: AgentAction = {
    stepId: ActionStepId.make(`step_${randomId()}`),
    runId: null,
    agent: `guest:${session.guest}` as AgentAction["agent"],
    toolName: "cobrowse_action",
    operation: input.operation,
    target: { _tag: "Tab", tabId: tabId as PreviewTabId, origin: null },
    risk: riskClass,
    reversibility: "reversible",
    // The guest's arguments never hold a secret, but the class and the grant do.
    argsRedacted: {
      operation: input.operation,
      riskClass,
      grantId: session.grantId,
    } as Record<string, JsonValue>,
    preview: null,
    declaredOrigins: [],
    requestedAt: iso(yield* Clock.currentTimeMillis) as never,
  };

  const scope: McpInvocationContext.McpThreadInvocationScope = {
    environmentId,
    capabilities: new Set<McpInvocationContext.McpCapability>(["preview"]),
    issuedAt: yield* Clock.currentTimeMillis,
    requestNamespace: session.id,
    thread: {
      threadId,
      providerSessionId: session.id,
      providerInstanceId: MIRROR_PROVIDER_INSTANCE_ID,
    },
    client: undefined,
  };

  // The signal ends the work in flight when the grant is revoked or the session closes.
  const signal = yield* Deferred.make<void, CoBrowseError>();
  cobrowse.trackWork(session.id, signal);
  const outcome = yield* Effect.race(
    pipeline.run(caller, action, () =>
      broker.invoke({
        scope,
        operation: input.operation,
        input: withoutTabId(input.input),
        tabId: tabId as PreviewTabId,
      }),
    ),
    Deferred.await(signal),
  ).pipe(
    Effect.map((result): GuestActionOutcome => ({ _tag: "Ran", result })),
    Effect.catch((error) => Effect.succeed(refusalFor(error))),
  );
  cobrowse.releaseWork(session.id, signal);
  return outcome;
});

const coBrowseMessage = (reason: CoBrowseRefusal): string => {
  switch (reason) {
    case "disabled":
      return "Co-browsing is off.";
    case "no-grant":
      return "That guest holds no grant for this tab.";
    case "revoked":
      return "That grant was revoked.";
    case "expired":
      return "That grant has expired.";
    case "wrong-target":
      return "That grant covers a different tab.";
    case "read-only":
      return "That grant is read-only.";
    case "class-not-granted":
      return "That grant does not cover this action.";
    case "ok":
      return "That action is allowed.";
  }
};

/** A refusal from the pipeline or from the grant, in the guest's words. */
const refusalFor = (error: unknown): GuestActionOutcome => {
  if (typeof error === "object" && error !== null && "_tag" in error) {
    const tag = String((error as { readonly _tag: unknown })._tag);
    if (tag === "CoBrowseError") {
      return refusal("revoked", "The co-browsing grant ended while that action ran.");
    }
  }
  return refusal("refused", browserToolMessage(error));
};

const browserToolMessage = (error: unknown): string => {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { readonly message: unknown }).message);
  }
  return String(error);
};

/** The tab comes from the grant, so a tab id in the guest's own input is dropped. */
const withoutTabId = (input: unknown): unknown => {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const { tabId: _tabId, ...rest } = input as Record<string, unknown>;
  return rest;
};

export const GuestActionInputSchema = Schema.Struct({
  sessionId: Schema.String,
  operation: Schema.String,
  input: Schema.optional(Schema.Unknown),
});
