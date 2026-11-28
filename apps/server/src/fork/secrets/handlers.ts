import * as Effect from "effect/Effect";
import {
  PreviewTabId,
  parseSecretRef,
  type AgentAction,
  type SecretFillResult,
} from "@t3tools/contracts";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { ApprovalLedger } from "../actions/ApprovalLedger.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { resolveCaller } from "../siteTools/caller.ts";
import {
  fillLogin,
  listRefs,
  secretFill,
  secretFillAuditArgs,
  type FillPorts,
} from "./SecretFill.ts";
import { FirstUse } from "./FirstUse.ts";
import { originsMatchExactly } from "./originGuard.ts";
import { SecretJobs } from "./SecretJobs.ts";
import { buildAction, tabOriginOf } from "./support.ts";
import { SecretsToolkit } from "./tools.ts";

const refOrigin = (secretRef: string): string | null => {
  try {
    return parseSecretRef(secretRef as never).origin;
  } catch {
    return null;
  }
};

/**
 * Asks Will before a credential's first use on a site, whatever grants or mode are on. Skipped
 * only when the tab is not on the credential's own origin, where the fill refuses anyway.
 */
const firstUseApproved = Effect.fn("secrets.firstUseApproved")(function* (
  action: AgentAction,
  ports: FillPorts,
  secretRef: string,
  origin: string | null,
) {
  const tabOrigin = yield* ports.tabOrigin;
  if (origin === null || tabOrigin === null || !originsMatchExactly(tabOrigin, origin)) return true;
  const firstUse = yield* FirstUse;
  const ledger = yield* ApprovalLedger;
  return yield* firstUse.require(ledger, action, secretRef);
});

const FIRST_USE_DENIED = { filled: false, reason: "denied" } satisfies SecretFillResult;

const handlers = {
  secret_refs: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* resolveCaller("secret_refs");
      const jobs = yield* SecretJobs;
      return yield* listRefs(jobs, input.origin);
    }),
  ),
  secret_fill: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("secret_fill");
      if (caller.readOnly)
        return yield* browserToolFailure(
          "read_only_lease",
          "This client was approved for read-only access; it cannot fill fields.",
        );
      const jobs = yield* SecretJobs;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const pipeline = yield* ActionPipeline;
      const control = yield* AgentControl;
      const tabId = PreviewTabId.make(input.tabId);
      const origin = refOrigin(input.secretRef);
      const ports: FillPorts = {
        tabOrigin: tabOriginOf(control, caller, input.tabId).pipe(Effect.orElseSucceed(() => null)),
        focus: (fieldRef) =>
          broker
            .invoke({
              scope,
              operation: "click",
              input: { locator: `aria-ref=${fieldRef}` },
              tabId,
              timeoutMs: 10_000,
            })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
        jobs,
      };
      const action = yield* buildAction({
        caller,
        toolName: "secret_fill",
        operation: "secret_fill",
        tabId,
        origin,
        risk: "input",
        args: secretFillAuditArgs(input, origin),
      });
      if (!(yield* firstUseApproved(action, ports, input.secretRef, origin)))
        return FIRST_USE_DENIED;
      return yield* pipeline.run(caller, action, () => secretFill(ports, input));
    }),
  ),
  fill_credential: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("fill_credential");
      if (caller.readOnly)
        return yield* browserToolFailure(
          "read_only_lease",
          "This client was approved for read-only access; it cannot fill fields.",
        );
      const jobs = yield* SecretJobs;
      const pipeline = yield* ActionPipeline;
      const control = yield* AgentControl;
      const tabId = PreviewTabId.make(input.tabId);
      const origin = refOrigin(input.secretRef);
      const ports: FillPorts = {
        tabOrigin: tabOriginOf(control, caller, input.tabId).pipe(Effect.orElseSucceed(() => null)),
        focus: () => Effect.succeed(true),
        jobs,
      };
      const action = yield* buildAction({
        caller,
        toolName: "fill_credential",
        operation: "fill_credential",
        tabId,
        origin,
        risk: "input",
        args: secretFillAuditArgs(input, origin),
      });
      if (!(yield* firstUseApproved(action, ports, input.secretRef, origin)))
        return FIRST_USE_DENIED;
      return yield* pipeline.run(caller, action, () => fillLogin(ports, input));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof SecretsToolkit.tools>;

export const layerTools = McpToolAccess.toLayer(SecretsToolkit, handlers);
