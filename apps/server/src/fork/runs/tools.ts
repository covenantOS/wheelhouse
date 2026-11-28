import {
  ActionStepId,
  ActionTarget,
  AgentAction,
  AgentRunId,
  Postcondition,
  ReplayScript,
  ReplayScriptId,
  RunReceipt,
  RunSummary,
  SiteManualEdit,
  StepRecord,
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
import { AgentIdentities } from "../browser/agents/identities.ts";
import { BrowserToolFailure } from "../browser/agents/errors.ts";
import { MissionRunRegistry } from "../mission/MissionRunRegistry.ts";
import { RunService } from "./RunService.ts";
import { RunStore } from "./RunStore.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  PreviewAutomationBroker.PreviewAutomationBroker,
  AgentControl,
  AgentIdentities,
  ActionPipeline,
  ApprovalLedger,
  RunService,
  RunStore,
  MissionRunRegistry,
];

const everyone = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope !== undefined && (scope.thread !== undefined || scope.client !== undefined);
};
const shared = <T extends Tool.Any>(tool: T): T =>
  tool.annotate(Tool.OpenWorld, true).annotate(McpSchema.EnabledWhen, everyone) as T;

const RunId = Schema.Struct({ runId: AgentRunId });
const ControlInput = Schema.Struct({
  runId: AgentRunId,
  control: Schema.Literals(["pause", "resume", "step", "skip"]),
});
const PlanSetInput = Schema.Struct({
  runId: AgentRunId,
  steps: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      target: ActionTarget,
      postcondition: Schema.NullOr(Postcondition),
    }),
  ),
});
const StepDoneInput = Schema.Struct({ runId: AgentRunId, stepId: ActionStepId });
const ReplayFindInput = Schema.Struct({
  origin: Schema.String,
  intent: Schema.String,
  slots: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
const ReplayRunInput = Schema.Struct({
  scriptId: ReplayScriptId,
  slots: Schema.Record(Schema.String, Schema.String),
});
const ReplayOutcome = Schema.Struct({
  script: ReplayScript,
  modelCalls: Schema.Number,
  divergedAt: Schema.NullOr(Schema.Number),
  healedAt: Schema.NullOr(Schema.Number),
  passed: Schema.Boolean,
  steps: Schema.Array(
    Schema.Struct({
      index: Schema.Number,
      passed: Schema.Boolean,
      healedBy: Schema.NullOr(Schema.String),
    }),
  ),
  edits: Schema.Array(SiteManualEdit),
});
const ManualReadInput = Schema.Struct({ origin: Schema.String });
const ManualDocument = Schema.Struct({
  origin: Schema.String,
  sections: Schema.Array(Schema.Struct({ section: Schema.String, text: Schema.String })),
  edits: Schema.Array(SiteManualEdit),
  updatedAt: Schema.String,
});

const PlanSet = shared(
  Tool.make("plan_set", {
    description:
      "Replace the run's stepped plan with typed targets and independent postconditions.",
    parameters: PlanSetInput,
    success: Schema.NullOr(RunSummary),
    failure: BrowserToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Set run plan"),
);
const PlanStepDone = shared(
  Tool.make("plan_step_done", {
    description:
      "Publish an existing ActionPipeline step into the run plan, checklist, receipt and checkpoint.",
    parameters: StepDoneInput,
    success: Schema.Boolean,
    failure: BrowserToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Check plan step present"),
);
const RunAction = shared(
  Tool.make("run_action", {
    description:
      "Execute one run action through classification, approval, verification and recording.",
    parameters: Schema.Struct({ action: AgentAction, postcondition: Schema.NullOr(Postcondition) }),
    success: StepRecord,
    failure: BrowserToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Run verified action")
    .annotate(Tool.Destructive, true),
);
const RunControl = shared(
  Tool.make("run_control", {
    description: "Pause, resume, execute one step or skip the current step of a run.",
    parameters: ControlInput,
    success: Schema.Boolean,
    failure: BrowserToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Control run"),
);
const RunReceiptTool = shared(
  Tool.make("run_receipt", {
    description:
      "Read a run receipt with writes, undo coverage, model tokens, cache rate and verification.",
    parameters: RunId,
    success: Schema.NullOr(RunReceipt),
    failure: BrowserToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Read run receipt")
    .annotate(Tool.Readonly, true),
);
const UndoRunStep = shared(
  Tool.make("undo_run_step", {
    description: "Undo a recorded browser navigation or form write through the action pipeline.",
    parameters: Schema.Struct({ stepId: ActionStepId }),
    success: Schema.Boolean,
    failure: BrowserToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Undo run step")
    .annotate(Tool.Destructive, true),
);
const MakeReplay = shared(
  Tool.make("run_make_replay", {
    description: "Create a replay from a finished run's verified steps and captured locators.",
    parameters: RunId,
    success: Schema.NullOr(ReplayScript),
    failure: BrowserToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Make replay"),
);
const ReplayFind = shared(
  Tool.make("replay_find", {
    description: "Find a replay by exact origin and normalized intent before starting agent work.",
    parameters: ReplayFindInput,
    success: Schema.NullOr(ReplayScript),
    failure: BrowserToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Find replay")
    .annotate(Tool.Readonly, true),
);
const ReplayRun = shared(
  Tool.make("replay_run", {
    description: "Replay verified steps without a model unless every self-healing rung fails.",
    parameters: ReplayRunInput,
    success: ReplayOutcome,
    failure: BrowserToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Run replay")
    .annotate(Tool.Destructive, true),
);
const ManualRead = shared(
  Tool.make("manual_read", {
    description: "Read the site's manual sections and accumulated corrections.",
    parameters: ManualReadInput,
    success: ManualDocument,
    failure: BrowserToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Read site manual")
    .annotate(Tool.Readonly, true),
);
const ManualEdit = shared(
  Tool.make("manual_edit", {
    description:
      "Append or replace a site manual section, including takeover and replay corrections.",
    parameters: SiteManualEdit,
    success: Schema.Struct({ ok: Schema.Boolean }),
    failure: BrowserToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Edit site manual"),
);
const DraftSop = shared(
  Tool.make("run_draft_sop", {
    description:
      "Create a Flow SOP draft from a finished verified run; publishing stays a human action.",
    parameters: RunId,
    success: Schema.Unknown,
    failure: BrowserToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Draft Flow SOP"),
);

export const RunsToolkit = Toolkit.make(
  PlanSet,
  PlanStepDone,
  RunAction,
  RunControl,
  RunReceiptTool,
  UndoRunStep,
  MakeReplay,
  ReplayFind,
  ReplayRun,
  ManualRead,
  ManualEdit,
  DraftSop,
);
export type RunsToolkit = typeof RunsToolkit;
