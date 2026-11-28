/**
 * The agent fabric: byte-stable preludes for the
 * prompt cache, personas, spawned children, sheet runs and compete. Prelude sources live in
 * `fork/preludes/`; the server builder (`apps/server/src/fork/fabric/prelude.ts`) turns a
 * `PreludeInput` into the exact same bytes and hash every time.
 */
import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";
import { RiskClass, SpeedMode } from "./actions.ts";
import { AgentRunId, JsonSchemaObject, PersonaId, Sha256Hex } from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import { ModelChoice, ModelStepKind } from "./runs.ts";

export const PreludeTool = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  description: Schema.String.check(Schema.isMaxLength(4_096)),
  inputSchema: JsonSchemaObject,
});
export type PreludeTool = typeof PreludeTool.Type;

export const PreludeMemory = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  text: Schema.String.check(Schema.isMaxLength(200_000)),
});
export type PreludeMemory = typeof PreludeMemory.Type;

/**
 * Everything that goes before the per-agent variables, in this order: system text, the tool list
 * sorted by name, the memory snapshot sorted by name. No date, time, run id, thread id or host.
 */
export const PreludeInput = Schema.Struct({
  persona: PersonaId,
  system: Schema.String.check(Schema.isMaxLength(200_000)),
  tools: Schema.Array(PreludeTool),
  memory: Schema.Array(PreludeMemory),
});
export type PreludeInput = typeof PreludeInput.Type;

export const BuiltPrelude = Schema.Struct({
  persona: PersonaId,
  text: Schema.String,
  hash: Sha256Hex,
  toolNames: Schema.Array(Schema.String),
});
export type BuiltPrelude = typeof BuiltPrelude.Type;

/** @public */
export const PRELUDE_FILE_EXTENSION = ".md";
/** @public */
export const PRELUDE_DIRECTORY = "fork/preludes";

export const PersonaPolicy = Schema.Struct({
  /** A persona can only narrow Will's grants: classes above this never run without asking. */
  maxRiskWithoutAsking: RiskClass,
  alwaysAsk: Schema.Array(RiskClass),
  speed: SpeedMode,
});
export type PersonaPolicy = typeof PersonaPolicy.Type;

export const Persona = Schema.Struct({
  id: PersonaId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  description: Schema.String.check(Schema.isMaxLength(512)),
  preludeFile: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  tools: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  models: Schema.Array(Schema.Struct({ kind: ModelStepKind, choice: ModelChoice })),
  policy: PersonaPolicy,
});
export type Persona = typeof Persona.Type;

export const SpawnTask = Schema.Struct({
  brief: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  tabId: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type SpawnTask = typeof SpawnTask.Type;

export const AgentSpawnInput = Schema.Struct({
  parentRunId: AgentRunId,
  persona: PersonaId,
  tasks: Schema.Array(SpawnTask).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  budgetUsd: Schema.NullOr(Schema.Finite),
  provider: Schema.NullOr(ProviderInstanceId),
});
export type AgentSpawnInput = typeof AgentSpawnInput.Type;

/** @public */
export const SHEET_RUN_MAX_LOCAL_CONCURRENCY = 8;

export const SheetSource = Schema.Union([
  Schema.TaggedStruct("Csv", { path: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)) }),
  Schema.TaggedStruct("GoogleSheet", {
    spreadsheetId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    range: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  }),
]);
export type SheetSource = typeof SheetSource.Type;

export const SheetRunInput = Schema.Struct({
  source: SheetSource,
  template: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  resultColumns: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  persona: PersonaId,
  concurrency: PositiveInt,
});
export type SheetRunInput = typeof SheetRunInput.Type;

export const SheetRowStatus = Schema.Struct({
  row: NonNegativeInt,
  status: Schema.Literals(["queued", "running", "done", "failed", "skipped"]),
  runId: Schema.NullOr(AgentRunId),
  machine: Schema.Literals(["pc", "lewis"]),
});
export type SheetRowStatus = typeof SheetRowStatus.Type;

export const CompeteInput = Schema.Struct({
  task: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  contenders: Schema.Array(Schema.Struct({ persona: PersonaId, choice: ModelChoice })).check(
    Schema.isMinLength(2),
  ),
  readOnly: Schema.Boolean,
});
export type CompeteInput = typeof CompeteInput.Type;

/** @public */
export const FABRIC_HTTP_PREFIX = "/api/slp-browser/fabric";

/** @public */
export const FABRIC_AREA = defineArea({
  area: "fabric",
  methods: {
    personas: { input: Schema.Void, output: Schema.Array(Persona) },
  },
  events: {},
});
