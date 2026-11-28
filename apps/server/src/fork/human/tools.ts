/**
 * The human tools: `human_ask` puts one question to the user from an
 * agent. The ask lands on the device touched last and escalates to mobile after 60 s.
 */
import {
  AgentRunId,
  BrowserOrigin,
  HumanAnswer,
  HumanAskKind,
  HumanAskUrgency,
  HumanPick,
  JsonValue,
  OrchestratorMcpFailure,
  PreviewAutomationError,
  PreviewTabId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { BrowserToolFailure } from "../browser/agents/errors.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { HumanService } from "./HumanService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  PreviewAutomationBroker.PreviewAutomationBroker,
  AgentControl,
  AgentIdentities,
  ActionPipeline,
  HumanService,
];

const HumanFailure = Schema.Union([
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

const shared = <T extends Tool.Any>(tool: T): T =>
  tool.annotate(Tool.OpenWorld, true).annotate(McpSchema.EnabledWhen, everyone) as T;

/** Two minutes is the default wait; the phone takes the ask after 60 s. */
export const HUMAN_ASK_DEFAULT_TIMEOUT_MS = 120_000;

export const HumanAskInput = Schema.Struct({
  question: Schema.String,
  kind: HumanAskKind,
  default: Schema.optional(JsonValue),
  timeoutMs: Schema.optional(Schema.Number),
  urgency: Schema.optional(HumanAskUrgency),
  origin: Schema.optional(BrowserOrigin),
  tabId: Schema.optional(PreviewTabId),
  runId: Schema.optional(AgentRunId),
  /** The tabs, elements or files Will can pick from, for the pick kinds. */
  picks: Schema.optional(Schema.Array(HumanPick)),
});
export type HumanAskInput = typeof HumanAskInput.Type;

const HumanAskTool = shared(
  Tool.make("human_ask", {
    description:
      "Put one question to Will and wait for his answer. Kinds: Confirm, Choice, Text, Number, PickTab, PickElement, PickFile, Form (a JSON Schema), ApproveBatch (rows to approve, edit or skip) and Review (a diff, a table or a live tab). The ask goes to the device he touched last and moves to the phone after 60 s. Always pass a default and a timeoutMs: when the timeout runs out the default is the answer, so nothing blocks forever.",
    parameters: HumanAskInput,
    success: HumanAnswer,
    failure: HumanFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Ask Will")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

export const HumanToolkit = Toolkit.make(HumanAskTool);

export type HumanToolkit = typeof HumanToolkit;
