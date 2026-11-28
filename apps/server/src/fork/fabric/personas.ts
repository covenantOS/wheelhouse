// @effect-diagnostics nodeBuiltinImport:off -- persona preludes are checked-in files read once at service start.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  PersonaId,
  ProviderInstanceId,
  type ModelChoice,
  type ModelStepKind,
  type Persona,
} from "@t3tools/contracts";

/** `"*"` in a persona's tool list means every tool the server registers. */
export const ALL_TOOLS = "*";

const PI = ProviderInstanceId.make("pi");
const CLAUDE = ProviderInstanceId.make("claudeAgent");

const deepseek: ModelChoice = {
  _tag: "Model",
  providerInstanceId: PI,
  model: "morph/morph-dsv41flash-1017",
};
const kimi: ModelChoice = { _tag: "Model", providerInstanceId: PI, model: "morph/morph-kimik31" };
const haiku: ModelChoice = {
  _tag: "Model",
  providerInstanceId: CLAUDE,
  model: "claude-haiku-5-5",
};

const route = (entries: Partial<Record<ModelStepKind, ModelChoice>>): Persona["models"] =>
  (Object.entries(entries) as ReadonlyArray<[ModelStepKind, ModelChoice]>).map(
    ([kind, choice]) => ({ kind, choice }),
  );

const READ_TOOLS = [
  "browser_tabs",
  "browser_request_tab",
  "browser_return_tab",
  "browser_status",
  "browser_snapshot",
  "browser_wait_for",
  "browser_open",
  "browser_close",
  "browser_navigate",
  "page_map",
  "space_read",
  "subscribe",
  "wait_event",
  "site_tools",
  "read",
  "manual_read",
  "prefs_read",
  "plan_set",
  "plan_step_done",
  "run_receipt",
  "human_ask",
  "persona_list",
] as const;

const ACT_TOOLS = [
  "browser_act",
  "browser_dialog",
  "site_call",
  "site_teach",
  "form_fill",
] as const;
const FILE_TOOLS = ["files_list", "files_read", "files_save", "files_upload"] as const;
const NATIVE_TOOLS = [
  "native_windows",
  "native_snapshot",
  "native_act",
  "native_launch",
  "native_screenshot",
  "native_release",
  "native_plan",
] as const;
const SECRET_TOOLS = ["secret_refs", "secret_fill", "fill_credential"] as const;

const OTHER_WHEELHOUSE_TOOLS = [
  "run_action",
  "run_control",
  "undo_run_step",
  "run_make_replay",
  "manual_edit",
  "run_draft_sop",
  "agent_spawn",
  "agent_merge",
  "sheet_run",
  "compete",
  "vision_marks",
  "vision_act",
  "files_to_drive",
  "undo",
  "replay_find",
  "replay_run",
  "browser_evaluate",
  "browser_script_write",
  "browser_handoff",
  "browser_recording_start",
  "browser_recording_stop",
  "handoff",
] as const;

const sorted = (...groups: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<string> =>
  [...new Set(groups.flat())].toSorted();

/** Every tool name the fork registers; a persona's allowlist narrows these and leaves T3's own tools alone. */
export const WHEELHOUSE_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...READ_TOOLS,
  ...ACT_TOOLS,
  ...FILE_TOOLS,
  ...NATIVE_TOOLS,
  ...SECRET_TOOLS,
  ...OTHER_WHEELHOUSE_TOOLS,
]);

/** Section 2.10: a prelude file, a tool allowlist, a model route, a policy, a default speed. */
export const BUILT_IN_PERSONAS: ReadonlyArray<Persona> = [
  {
    id: PersonaId.make("default"),
    name: "Wheelhouse agent",
    description: "Every tool, user grants as they are.",
    preludeFile: "default.md",
    tools: [ALL_TOOLS],
    models: route({ act: deepseek, extract: deepseek, plan: kimi, draft: kimi, vision: haiku }),
    policy: { maxRiskWithoutAsking: "destructive", alwaysAsk: [], speed: "normal" },
  },
  {
    id: PersonaId.make("seo-auditor"),
    name: "SEO auditor",
    description: "Audits a site or page. Reads, inspects and reports; never sends or publishes.",
    preludeFile: "seo-auditor.md",
    tools: sorted(READ_TOOLS, ["files_read", "files_save"], ["site_teach"]),
    models: route({ act: deepseek, extract: deepseek, judge: deepseek, plan: kimi }),
    policy: {
      maxRiskWithoutAsking: "input",
      alwaysAsk: ["people", "money", "publish", "account", "destructive"],
      speed: "quick",
    },
  },
  {
    id: PersonaId.make("bookkeeper"),
    name: "Bookkeeper",
    description:
      "Invoices, bills and reconciliation. Money always asks; native QuickBooks allowed.",
    preludeFile: "bookkeeper.md",
    tools: sorted(READ_TOOLS, ACT_TOOLS, FILE_TOOLS, NATIVE_TOOLS, SECRET_TOOLS),
    models: route({ act: deepseek, extract: deepseek, plan: kimi, judge: kimi }),
    policy: {
      maxRiskWithoutAsking: "submit",
      alwaysAsk: ["money", "people", "publish", "account", "destructive"],
      speed: "careful",
    },
  },
  {
    id: PersonaId.make("outreach-drafter"),
    name: "Outreach drafter",
    description: "Researches a person, writes the message, never sends it. People always asks.",
    preludeFile: "outreach-drafter.md",
    tools: sorted(READ_TOOLS, ["files_read", "files_save"]),
    models: route({ act: deepseek, extract: deepseek, draft: kimi, judge: deepseek }),
    policy: {
      maxRiskWithoutAsking: "input",
      alwaysAsk: ["people", "money", "publish", "account", "destructive"],
      speed: "normal",
    },
  },
  {
    id: PersonaId.make("researcher"),
    name: "Researcher",
    description:
      "Read only. Reads pages, files and Keystone tools, cites sources, changes nothing.",
    preludeFile: "researcher.md",
    tools: sorted(READ_TOOLS, ["files_list", "files_read"]),
    models: route({ act: deepseek, extract: deepseek, judge: deepseek, plan: kimi }),
    policy: {
      maxRiskWithoutAsking: "navigate",
      alwaysAsk: ["input", "submit", "people", "money", "publish", "account", "destructive"],
      speed: "lightning",
    },
  },
];

export const DEFAULT_PERSONA_ID = PersonaId.make("default");

export interface LoadedPersona {
  readonly persona: Persona;
  /** The prelude file's text, or null while its owner lane has not written it yet. */
  readonly preludeText: string | null;
}

/**
 * Reads each persona's prelude from `preludeDirectory`; a file missing there falls back to
 * `bundled` (the copy built into the server), and a persona with neither is unavailable.
 */
export function loadPersonas(
  preludeDirectory: string | null,
  personas: ReadonlyArray<Persona> = BUILT_IN_PERSONAS,
  bundled: Readonly<Record<string, string>> = {},
): ReadonlyArray<LoadedPersona> {
  return personas.map((persona) => {
    const file =
      preludeDirectory === null ? null : NodePath.join(preludeDirectory, persona.preludeFile);
    return {
      persona,
      preludeText:
        file !== null && NodeFS.existsSync(file)
          ? NodeFS.readFileSync(file, "utf8")
          : (bundled[persona.preludeFile] ?? null),
    };
  });
}

export function findPersona(
  loaded: ReadonlyArray<LoadedPersona>,
  id: string,
): LoadedPersona | undefined {
  return loaded.find((entry) => entry.persona.id === id);
}

/** The tools a persona may see: its allowlist intersected with what the server registers. */
export function personaToolNames(
  persona: Persona,
  registered: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (persona.tools.includes(ALL_TOOLS)) return registered.toSorted();
  const allowed = new Set(persona.tools);
  return registered.filter((name) => allowed.has(name)).toSorted();
}

/** The model a persona pins for a step kind, if any. */
export function personaModelFor(persona: Persona, kind: ModelStepKind): ModelChoice | undefined {
  return persona.models.find((entry) => entry.kind === kind)?.choice;
}
