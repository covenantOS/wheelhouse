/**
 * Caller resolution for the human tools, kept lane-local so this lane needs no edit in another
 * lane's folder: a thread caller, or an outside client through its recorded identity.
 */
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { type AgentCaller, AgentControl } from "../browser/agents/AgentControl.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";

const MIRROR_PROVIDER_INSTANCE_ID = ProviderInstanceId.make("slp-browser-mirror");

export const agentKeyOf = (caller: AgentCaller) =>
  caller.principal._tag === "Thread"
    ? (`thread:${caller.principal.threadId}` as const)
    : (`client:${caller.principal.clientId}` as const);

export const resolveCaller = Effect.fn("Human.resolveCaller")(function* (toolName: string) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const control = yield* AgentControl;
  if (scope.thread !== undefined) {
    const caller = yield* control.threadCaller(
      { threadId: scope.thread.threadId, providerInstanceId: scope.thread.providerInstanceId },
      scope.environmentId,
    );
    if (!scope.capabilities.has("preview")) {
      const failure = browserToolFailure(
        "browser_unavailable",
        "Browser tools are off for this thread.",
      );
      yield* control.auditRefusal(caller, toolName, failure);
      return yield* failure;
    }
    return { caller };
  }
  if (scope.client !== undefined) {
    const identities = yield* AgentIdentities;
    const identity = yield* identities.forSession({
      sessionId: scope.client.sessionId,
      clientName: scope.client.label,
      readOnly: scope.client.access === "read-only",
    });
    const caller = yield* control.outsideCaller(identity, scope.environmentId, toolName);
    return { caller };
  }
  return yield* browserToolFailure("no_grant", "This credential cannot use the browser.");
});

export { MIRROR_PROVIDER_INSTANCE_ID };
