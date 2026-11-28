/**
 * `prefs_read`: site preferences saved by the user. Agents read them; only the user's explicit
 * choices (the site menu or "always for this site" on an answer) write them, so a page cannot talk
 * an agent into saving a default.
 */
import { JsonValue } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import { SecretFailure, secretDependencies, sharedTool } from "../secrets/tools.ts";
import { SitePrefs } from "./SitePrefs.ts";

export const PrefsReadInput = Schema.Struct({
  origin: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(2_048)),
});

export const PrefsReadResult = Schema.Struct({
  origin: Schema.String,
  prefs: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      value: JsonValue,
      source: Schema.Literals(["will", "answer", "habit"]),
      updatedAt: Schema.String,
    }),
  ),
});

const PrefsReadTool = sharedTool(
  Tool.make("prefs_read", {
    description:
      "Read the user's saved preferences for a site origin: which account or space to use, default choices and habits learned from prior answers. Apply them before asking. Read only.",
    parameters: PrefsReadInput,
    success: PrefsReadResult,
    failure: SecretFailure,
    dependencies: [...secretDependencies, SitePrefs],
  })
    .annotate(Tool.Title, "Read site preferences")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

export const PrefsToolkit = Toolkit.make(PrefsReadTool);
export type PrefsToolkit = typeof PrefsToolkit;
