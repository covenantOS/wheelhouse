import {
  ActionTarget,
  JsonValue,
  Postcondition,
  RiskClass,
  VerificationResult,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const PlanOperation = Schema.String.check(Schema.isMaxLength(128));

export const CrossAppStep = Schema.Struct({
  id: Schema.String.check(Schema.isMaxLength(64)),
  title: Schema.String.check(Schema.isMaxLength(256)),
  target: ActionTarget,
  operation: PlanOperation,
  args: Schema.Record(Schema.String, JsonValue),
  risk: Schema.optional(RiskClass),
  postcondition: Schema.optional(Schema.NullOr(Postcondition)),
  optional: Schema.optional(Schema.Boolean),
});
export type CrossAppStep = typeof CrossAppStep.Type;

export const CrossAppPlan = Schema.Struct({
  title: Schema.String.check(Schema.isMaxLength(256)),
  dryRun: Schema.Boolean,
  steps: Schema.Array(CrossAppStep).check(Schema.isMaxLength(24)),
});
export type CrossAppPlan = typeof CrossAppPlan.Type;

const StepOutcome = Schema.Literals(["done", "refused", "failed", "skipped", "dry-run"]);

export const CrossAppStepReport = Schema.Struct({
  stepId: Schema.String,
  title: Schema.String,
  outcome: StepOutcome,
  risk: RiskClass,
  verification: VerificationResult,
  output: Schema.NullOr(JsonValue),
  error: Schema.NullOr(Schema.String),
});
export type CrossAppStepReport = typeof CrossAppStepReport.Type;

export const CrossAppPlanReport = Schema.Struct({
  title: Schema.String,
  dryRun: Schema.Boolean,
  stoppedAt: Schema.NullOr(Schema.String),
  steps: Schema.Array(CrossAppStepReport),
});
export type CrossAppPlanReport = typeof CrossAppPlanReport.Type;
