/**
 * `secret_refs`, `secret_fill` and `fill_credential`. Agents
 * name a saved login by reference; the desktop broker resolves and types it. A result says
 * "filled" or why not, never a value.
 */
import {
  OrchestratorMcpFailure,
  PreviewAutomationError,
  SecretFillInput,
  SecretFillResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { ApprovalLedger } from "../actions/ApprovalLedger.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { BrowserToolFailure } from "../browser/agents/errors.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { FirstUse } from "./FirstUse.ts";
import { SecretJobs } from "./SecretJobs.ts";

export const secretDependencies = [
  McpInvocationContext.McpInvocationContext,
  PreviewAutomationBroker.PreviewAutomationBroker,
  AgentControl,
  AgentIdentities,
  ActionPipeline,
  SecretJobs,
];

const credentialDependencies = [...secretDependencies, ApprovalLedger, FirstUse];

export const SecretFailure = Schema.Union([
  BrowserToolFailure,
  PreviewAutomationError,
  OrchestratorMcpFailure,
]);

const everyone = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope !== undefined && (scope.thread !== undefined || scope.client !== undefined);
};

export const sharedTool = <T extends Tool.Any>(tool: T): T =>
  tool.annotate(Tool.OpenWorld, true).annotate(McpSchema.EnabledWhen, everyone) as T;

export const SecretFillLoginInput = Schema.Struct({
  tabId: SecretFillInput.fields.tabId,
  secretRef: SecretFillInput.fields.secretRef,
});

export const SecretRefsInput = Schema.Struct({
  origin: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(2_048)),
});

export const SecretRefsResult = Schema.Struct({
  origin: Schema.String,
  refs: Schema.Array(Schema.String),
  hasTotp: Schema.Boolean,
});

const SecretRefsTool = sharedTool(
  Tool.make("secret_refs", {
    description:
      "List the saved-login references available for a site origin (cred:<origin>#<username>) and whether a 2FA seed is stored. References only: you never see a password. Pass a reference to secret_fill or fill_credential.",
    parameters: SecretRefsInput,
    success: SecretRefsResult,
    failure: SecretFailure,
    dependencies: secretDependencies,
  })
    .annotate(Tool.Title, "List saved logins")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const SecretFillTool = sharedTool(
  Tool.make("secret_fill", {
    description:
      "Type a saved login into one field by reference. fieldRef is an aria-ref from browser_snapshot (the username, email or password input); secretRef is cred:<origin>#<username> from secret_refs. The browser checks that the page origin equals the reference origin and that the field is a login field, then types it. The result is only filled true or false with a reason: you never see the value. Submit with your own click.",
    parameters: SecretFillInput,
    success: SecretFillResult,
    failure: SecretFailure,
    dependencies: credentialDependencies,
  })
    .annotate(Tool.Title, "Fill a field from a saved login")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const FillCredentialTool = sharedTool(
  Tool.make("fill_credential", {
    description:
      "Fill the username and password of the login form on a tab from a saved login reference (cred:<origin>#<username>), in one call. The browser finds the form, checks that the page origin equals the reference origin, and types both values. The result is only filled true or false with a reason: you never see the password. It does not press Sign in.",
    parameters: SecretFillLoginInput,
    success: SecretFillResult,
    failure: SecretFailure,
    dependencies: credentialDependencies,
  })
    .annotate(Tool.Title, "Fill a login form from a saved login")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

export const SecretsToolkit = Toolkit.make(SecretRefsTool, SecretFillTool, FillCredentialTool);
export type SecretsToolkit = typeof SecretsToolkit;
