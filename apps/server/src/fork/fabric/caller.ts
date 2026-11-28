/**
 * The same caller resolution the wave-1 toolkit uses (thread caller, or an outside client via
 * its recorded identity). Kept lane-local so L22 needs no wave-1 file edits.
 */
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { type AgentCaller, AgentControl, callerThreadId } from "../browser/agents/AgentControl.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";

const MIRROR_PROVIDER_INSTANCE_ID = ProviderInstanceId.make("slp-browser-mirror");

const mirrorSessionId = (caller: AgentCaller) =>
  caller.principal._tag === "OutsideClient"
    ? `slp-mirror:${caller.principal.clientId}`
    : `slp-thread:${caller.principal.threadId}`;

const brokerScope = (
  scope: McpInvocationContext.McpInvocationScope,
  caller: AgentCaller,
): McpInvocationContext.McpThreadInvocationScope =>
  scope.thread !== undefined
    ? (scope as McpInvocationContext.McpThreadInvocationScope)
    : {
        environmentId: scope.environmentId,
        capabilities: new Set<McpInvocationContext.McpCapability>(["preview"]),
        issuedAt: scope.issuedAt,
        requestNamespace: mirrorSessionId(caller),
        client: scope.client,
        thread: {
          threadId: callerThreadId(caller.principal),
          providerSessionId: mirrorSessionId(caller),
          providerInstanceId: MIRROR_PROVIDER_INSTANCE_ID,
        },
      };

export const resolveCaller = Effect.fn("Fabric.resolveCaller")(function* (toolName: string) {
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
    return { caller, scope: brokerScope(scope, caller) };
  }
  if (scope.client !== undefined) {
    const identities = yield* AgentIdentities;
    const identity = yield* identities.forSession({
      sessionId: scope.client.sessionId,
      clientName: scope.client.label,
      readOnly: scope.client.access === "read-only",
    });
    const caller = yield* control.outsideCaller(identity, scope.environmentId, toolName);
    return { caller, scope: brokerScope(scope, caller) };
  }
  return yield* browserToolFailure("no_grant", "This credential cannot use the browser.");
});
