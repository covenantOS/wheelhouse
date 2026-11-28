/**
 * The caller every browser tool runs as: the thread's own caller, or
 * an outside client reached through its recorded identity, plus the invocation scope a broker call
 * runs on. One copy, so the toolkit and every lane that shares browser tools resolve it the same way.
 */
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import { AgentControl, callerThreadId, type AgentCaller } from "../agents/AgentControl.ts";
import { browserToolFailure } from "../agents/errors.ts";
import { AgentIdentities } from "../agents/identities.ts";

const MIRROR_PROVIDER_INSTANCE_ID = ProviderInstanceId.make("slp-browser-mirror");

const mirrorSessionId = (caller: AgentCaller) =>
  caller.principal._tag === "OutsideClient"
    ? `slp-mirror:${caller.principal.clientId}`
    : `slp-thread:${caller.principal.threadId}`;

/** The thread scope a call runs on: the caller's own thread, or an outside client's mirror thread. */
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

export const resolveCaller = Effect.fn("BrowserToolkit.resolveCaller")(function* (
  toolName: string,
) {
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
