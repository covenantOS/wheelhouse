/**
 * `form_fill`: fill a form from the best known facts and show
 * where each value came from. It fills and never submits; submitting is a separate action with
 * its own risk class. The result lists what was filled with its source, never the values.
 */
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import { SecretFailure, secretDependencies, sharedTool } from "../secrets/tools.ts";
import { FormAutopilot } from "./FormAutopilot.ts";

export const FormFillToolInput = Schema.Struct({
  tabId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  client: Schema.optional(Schema.String.check(Schema.isMaxLength(128))).annotate({
    description:
      "Client slug from clients_list when the form is for that client; unlocks Keystone client_profile, the Flow project and the vault contact note.",
  }),
  selector: Schema.optional(Schema.String.check(Schema.isMaxLength(512))).annotate({
    description: "CSS selector of one form or container. Omit to scan the whole page.",
  }),
  values: Schema.optional(
    Schema.Record(Schema.String, Schema.String.check(Schema.isMaxLength(500))),
  ).annotate({
    description:
      "Values the task itself gives you, keyed by firstName, lastName, fullName, email, phone, company, jobTitle, website, address1, address2, city, state, zip, country, username or message. Shown as 'from your request'.",
  }),
  overwrite: Schema.optional(Schema.Boolean),
  sources: Schema.optional(Schema.Array(Schema.Literals(["prefs", "keystone", "flow", "vault"]))),
});

const Source = Schema.Literals(["keystone", "flow", "vault", "prefs", "human"]);

export const FormFillToolResult = Schema.Struct({
  origin: Schema.String,
  applied: Schema.Number,
  filled: Schema.Array(
    Schema.Struct({
      marker: Schema.String,
      label: Schema.String,
      key: Schema.String,
      source: Source,
      detail: Schema.String,
      updatedAt: Schema.NullOr(Schema.String),
      confidence: Schema.Number,
    }),
  ),
  skipped: Schema.Array(
    Schema.Struct({ marker: Schema.String, label: Schema.String, reason: Schema.String }),
  ),
  needs: Schema.Array(
    Schema.Struct({
      marker: Schema.String,
      label: Schema.String,
      key: Schema.NullOr(Schema.String),
      type: Schema.String,
      required: Schema.Boolean,
      reason: Schema.Literals(["no-value", "low-confidence"]),
    }),
  ),
  humanForm: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  sourcesUsed: Schema.Array(Source),
  hint: Schema.NullOr(Schema.String),
  submitted: Schema.Literal(false),
});

const FormFillTool = sharedTool(
  Tool.make("form_fill", {
    description:
      "Fill the form on a tab from what is known: Will's per-site defaults, Keystone client_profile, the Flow project and the vault contact note, plus any values the task gave you. Each filled field shows a provenance chip on the page ('Keystone client_profile.phone, updated 2 days ago'). Low-confidence and unknown fields stay empty and come back in `needs` with a ready human_ask form schema. Passwords, one-time codes, card numbers, SSNs and birth dates are never filled here (use fill_credential, otp_fill, or Will). It never submits: click the site's own button yourself.",
    parameters: FormFillToolInput,
    success: FormFillToolResult,
    failure: SecretFailure,
    dependencies: [...secretDependencies, FormAutopilot],
  })
    .annotate(Tool.Title, "Fill a form with provenance")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

export const FormsToolkit = Toolkit.make(FormFillTool);
export type FormsToolkit = typeof FormsToolkit;
