import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { JsonValue } from "@t3tools/contracts";
import type {
  AgentRunId,
  Locator,
  PlanStep,
  ReplayScript,
  ReplayStep,
  SiteManualEdit,
  StepRecord,
} from "@t3tools/contracts";
import { fillSlots, requiredSlotKeys } from "./intent.ts";

export const REPLAY_VERSION = 1;

const decodeReplayArguments = Schema.decodeUnknownSync(Schema.Record(Schema.String, JsonValue));

export interface ReplayOptions {
  readonly id?: string;
  readonly at?: string;
  readonly origin?: string;
  readonly intent?: string;
}

const locatorsFor = (step: StepRecord): ReadonlyArray<Locator> => {
  const locators = step.action.argsRedacted.locators;
  if (!Array.isArray(locators)) return [];
  return locators.filter(
    (entry): entry is Locator =>
      Boolean(entry) &&
      typeof entry === "object" &&
      "_tag" in entry &&
      ["AriaRef", "RoleName", "TestId", "TextAnchor", "Css", "VisionMark"].includes(
        String(entry._tag),
      ),
  );
};

export function inferSlots(steps: ReadonlyArray<StepRecord>): ReplayScript["slots"] {
  return requiredSlotKeys(steps.map((step) => step.action.argsRedacted));
}

export function makeReplayScript(
  summary: {
    readonly runId: AgentRunId;
    readonly title: string;
    readonly plan: ReadonlyArray<PlanStep>;
    readonly declaredOrigins: ReadonlyArray<string>;
  },
  steps: ReadonlyArray<StepRecord>,
  options: ReplayOptions = {},
): ReplayScript {
  const origins = steps.flatMap((step) =>
    step.action.target._tag === "Tab" && step.action.target.origin !== null
      ? [step.action.target.origin]
      : step.action.target._tag === "SiteTool"
        ? [step.action.target.origin]
        : [],
  );
  const origin =
    options.origin ?? origins[0] ?? summary.declaredOrigins[0] ?? "https://replay.invalid";
  const replaySteps: ReadonlyArray<ReplayStep> = steps.map((step) => ({
    toolName: step.action.toolName,
    operation: step.action.operation,
    locators: locatorsFor(step),
    args: decodeReplayArguments({
      ...Object.fromEntries(
        Object.entries(step.action.argsRedacted).filter(([key]) => key !== "locators"),
      ),
      __risk: step.action.risk,
      __reversibility: step.action.reversibility,
      __target: step.action.target,
      __declaredOrigins: step.action.declaredOrigins,
    }),
    expectUrl:
      step.action.target._tag === "Tab"
        ? ((step.action.argsRedacted.url as string | undefined) ?? step.action.target.origin)
        : null,
    expectAnchorHash: null,
    postcondition: step.postcondition,
  }));
  return {
    id: (options.id ?? `replay:${summary.runId}:1`) as ReplayScript["id"],
    version: REPLAY_VERSION,
    origin,
    intent: options.intent ?? summary.title,
    slots: inferSlots(steps),
    steps: replaySteps,
    sourceRunId: summary.runId,
    createdAt: options.at ?? DateTime.formatIso(DateTime.nowUnsafe()),
  };
}

export interface ReplayStepResult {
  readonly index: number;
  readonly passed: boolean;
  readonly locator: Locator | null;
  readonly healedBy: string | null;
}

export interface ReplayAttemptPatch {
  readonly locators?: ReadonlyArray<Locator>;
  readonly manualStepIndex?: number;
}

export interface ReplayAdapter {
  readonly execute: (
    step: ReplayStep,
    locator: Locator | null,
    slots: Readonly<Record<string, string>>,
  ) => Promise<boolean>;
  readonly resnapshot?: (step: ReplayStep) => Promise<void>;
  readonly siteTool?: (step: ReplayStep) => Promise<ReplayAttemptPatch | null>;
  readonly manualAlternative?: (step: ReplayStep) => Promise<ReplayAttemptPatch | null>;
  readonly modelRecover?: (
    step: ReplayStep,
    divergence: number,
  ) => Promise<ReplayAttemptPatch | null>;
}

export interface ReplayOutcome {
  readonly script: ReplayScript;
  readonly steps: ReadonlyArray<ReplayStepResult>;
  readonly modelCalls: number;
  readonly divergedAt: number | null;
  readonly healedAt: number | null;
  readonly edits: ReadonlyArray<SiteManualEdit>;
  readonly passed: boolean;
}

const emptyResult = (script: ReplayScript): ReplayOutcome => ({
  script,
  steps: [],
  modelCalls: 0,
  divergedAt: null,
  healedAt: null,
  edits: [],
  passed: false,
});

const fillLocator = (locator: Locator, slots: Readonly<Record<string, string>>): Locator => {
  switch (locator._tag) {
    case "AriaRef":
      return { ...locator, ref: fillSlots(locator.ref, slots) };
    case "RoleName":
      return { ...locator, name: fillSlots(locator.name, slots) };
    case "TestId":
      return { ...locator, testId: fillSlots(locator.testId, slots) };
    case "TextAnchor":
      return { ...locator, text: fillSlots(locator.text, slots) };
    case "Css":
      return { ...locator, selector: fillSlots(locator.selector, slots) };
    case "VisionMark":
      return locator;
  }
};

export async function replayScript(
  source: ReplayScript,
  slots: Readonly<Record<string, string>>,
  adapter: ReplayAdapter,
): Promise<ReplayOutcome> {
  const script: ReplayScript = {
    ...source,
    steps: source.steps.map((step) => ({
      ...step,
      args: fillSlots(step.args, slots),
      locators: step.locators.map((locator) => fillLocator(locator, slots)),
    })),
  };
  if (script.steps.length === 0) return emptyResult(script);
  const results: ReplayStepResult[] = [];
  const edits: SiteManualEdit[] = [];
  let modelCalls = 0;
  let divergedAt: number | null = null;
  let healedAt: number | null = null;

  for (const [index, step] of script.steps.entries()) {
    let passed = await adapter.execute(step, step.locators[0] ?? null, slots);
    let usedLocator = step.locators[0] ?? null;
    let healedBy: string | null = null;
    if (!passed) {
      divergedAt ??= index;
      for (const locator of step.locators.slice(1)) {
        if (await adapter.execute(step, locator, slots)) {
          passed = true;
          usedLocator = locator;
          healedBy = "next-locator";
          break;
        }
      }
    }
    if (!passed && adapter.resnapshot) {
      await adapter.resnapshot(step);
      if (await adapter.execute(step, usedLocator, slots)) {
        passed = true;
        healedBy = "fresh-snapshot";
      }
    }
    const healers = [
      ["site-tool", adapter.siteTool],
      ["manual-alternative", adapter.manualAlternative],
    ] as const;
    for (const [name, heal] of healers) {
      if (passed || !heal) continue;
      const patch = await heal(step);
      if (!patch) continue;
      for (const locator of patch.locators ?? step.locators) {
        if (await adapter.execute(step, locator, slots)) {
          passed = true;
          usedLocator = locator;
          healedBy = name;
          break;
        }
      }
    }
    if (!passed && adapter.modelRecover) {
      modelCalls += 1;
      const patch = await adapter.modelRecover(step, index);
      if (patch) {
        for (const locator of patch.locators ?? step.locators) {
          if (await adapter.execute(step, locator, slots)) {
            passed = true;
            usedLocator = locator;
            healedBy = "model-recovery";
            break;
          }
        }
      }
    }
    results.push({ index, passed, locator: usedLocator, healedBy });
    if (!passed) {
      return { ...emptyResult(script), steps: results, modelCalls, divergedAt, healedAt, edits };
    }
    if (healedBy) {
      healedAt ??= index;
      edits.push({
        origin: script.origin,
        section: "Gotchas",
        op: "append",
        text: `Step ${index + 1} passed with ${healedBy}: ${usedLocator ? JSON.stringify(usedLocator) : "recovered locator"}.`,
        sourceRunId: script.sourceRunId,
        fromTakeover: false,
      });
    }
  }
  const updated: ReplayScript =
    edits.length === 0
      ? script
      : {
          ...script,
          version: source.version + 1,
          steps: script.steps.map((step, index) => ({
            ...step,
            locators: results[index]?.locator
              ? [
                  results[index]!.locator!,
                  ...step.locators.filter((locator) => locator !== results[index]?.locator),
                ]
              : step.locators,
          })),
        };
  return { script: updated, steps: results, modelCalls, divergedAt, healedAt, edits, passed: true };
}
