import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { ReplayScript } from "@t3tools/contracts";
import type {
  AgentAction,
  AgentRunId,
  ModelUsage,
  RunSummary,
  StepRecord,
} from "@t3tools/contracts";
import { checkpointAfterStep, resumeDecision } from "./durableRun.ts";
import { applyManualEdit, emptyManual, renderManual, takeoverCorrection } from "./manual.ts";
import {
  paceFromRateState,
  readMorphRateState,
  routeKimiWithinBudget,
  routeStep,
} from "./models.ts";
import { makeRunReceipt } from "./receipts.ts";
import { makeReplayScript, replayScript } from "./replay.ts";
import { scrubToStep } from "./scrub.ts";
import { sopDraftFromRun } from "./sop.ts";
import { evaluatePostcondition, verifyPostcondition } from "./verify.ts";

const summary = (overrides: Partial<RunSummary> = {}): RunSummary => ({
  runId: "run-fixture" as AgentRunId,
  parentRunId: null,
  title: "Create the fixture",
  agent: "persona:fixture" as RunSummary["agent"],
  personaId: null,
  machine: "pc",
  environmentId: "env-fixture" as RunSummary["environmentId"],
  threadId: null,
  state: "working",
  resumesAt: null,
  declaredOrigins: ["https://fixture.test"],
  plan: [
    {
      index: 0,
      title: "Read",
      target: { _tag: "None" },
      postcondition: { _tag: "ElementState", locator: "#ok", state: "visible" },
      status: "pending",
      verification: "unchecked",
    },
  ],
  stepCount: 0,
  preludeHash: null,
  preludeChanged: false,
  usage: [],
  startedAt: "2026-11-17T12:00:00.000Z",
  finishedAt: null,
  ...overrides,
});

const action = (index: number, risk: AgentAction["risk"] = "read"): AgentAction => ({
  stepId: `step-${index}` as AgentAction["stepId"],
  runId: "run-fixture" as AgentRunId,
  agent: "persona:fixture" as AgentAction["agent"],
  toolName: "browser_click",
  operation: "click",
  target: { _tag: "Tab", tabId: "tab-1" as never, origin: "https://fixture.test" },
  risk,
  reversibility: "reversible",
  argsRedacted: {
    url: "https://fixture.test/form?customer={customer_id}",
    locators: [
      { _tag: "Css", selector: "#save" },
      { _tag: "RoleName", role: "button", name: "Save" },
    ],
  },
  preview: { summary: "Save the fixture", recipients: [], body: null, amount: null, target: null },
  declaredOrigins: ["https://fixture.test"],
  requestedAt: `2026-11-17T12:00:0${index}.000Z`,
});

const step = (index: number, overrides: Partial<StepRecord> = {}): StepRecord => ({
  action: action(index),
  index,
  decision: { verdict: "allow", reason: "default-allow", grantId: null },
  outcome: { _tag: "Succeeded", verification: "passed" },
  postcondition: { _tag: "ElementState", locator: "#ok", state: "visible" },
  undo: null,
  network: [],
  beforeThumbnail: `before-${index}.png`,
  afterThumbnail: `after-${index}.png`,
  speed: "normal",
  startedAt: `2026-11-17T12:00:0${index}.000Z`,
  finishedAt: `2026-11-17T12:00:0${index}.100Z`,
  ...overrides,
});

const decodeReplay = Schema.decodeUnknownSync(ReplayScript);

const route = (kind: "act" | "judge" | "plan" | "replay") =>
  routeStep({ kind, personaId: null, callerHasVision: false });

describe("independent postconditions", () => {
  it("verifies URL, element, network, Keystone, file and native postconditions", () => {
    const observation = {
      url: "https://fixture.test/records/42",
      elements: { "#count": { state: "visible" as const, text: "42 records" } },
      network: [{ pathTemplate: "/records/42", method: "GET", status: 200, body: { total: 42 } }],
      keystone: { flow_get_task: { task: { status: "done" } } },
      files: { "drive/reports/42.pdf": 12_400 },
      native: { exported: "COMPLETE" },
    };
    expect([
      evaluatePostcondition({ _tag: "UrlMatches", pattern: "/records/42$" }, observation),
      evaluatePostcondition(
        { _tag: "ElementText", locator: "#count", contains: "42 records" },
        observation,
      ),
      evaluatePostcondition(
        {
          _tag: "NetworkResponse",
          pathTemplate: "/records/42",
          status: 200,
          field: "total",
          equals: 42,
        },
        observation,
      ),
      evaluatePostcondition(
        {
          _tag: "KeystoneValue",
          tool: "flow_get_task",
          args: {},
          field: "task.status",
          equals: "done",
        },
        observation,
      ),
      evaluatePostcondition(
        { _tag: "FileExists", path: "drive/reports/42.pdf", minBytes: 10_000 },
        observation,
      ),
      evaluatePostcondition(
        { _tag: "NativeValue", window: "window-1" as never, ref: "exported", equals: "COMPLETE" },
        observation,
      ),
    ]).toEqual(Array.from({ length: 6 }, () => Option.some(true)));
    expect(evaluatePostcondition({ _tag: "UrlMatches", pattern: "/records/42$" }, {})).toEqual(
      Option.none(),
    );
  });

  it("records and independently verifies every fixture step, with a separate fuzzy judge", async () => {
    const records = [step(0), step(1), step(2)];
    const verifications = await Promise.all(
      records.map((_record, index) =>
        verifyPostcondition(
          index === 2
            ? { _tag: "Judge", claim: "The receipt total is 42" }
            : { _tag: "ElementState", locator: "#ok", state: "visible" },
          { elements: { "#ok": { state: "visible" } } },
          { decide: async () => index === 2 },
        ),
      ),
    );
    expect(records.map((record) => record.outcome)).toEqual([
      { _tag: "Succeeded", verification: "passed" },
      { _tag: "Succeeded", verification: "passed" },
      { _tag: "Succeeded", verification: "passed" },
    ]);
    expect(verifications).toEqual(["passed", "passed", "passed"]);
  });
});

describe("replay", () => {
  it("persists targets, locators and risk in the canonical replay schema", () => {
    const script = makeReplayScript(summary(), [step(0)], { at: "2026-11-17T12:01:00.000Z" });
    const decoded = decodeReplay(JSON.parse(JSON.stringify(script)));
    expect(decoded.steps[0]?.args.__target).toEqual(action(0).target);
    expect(decoded.steps[0]?.args.locators).toBeUndefined();
    expect(decoded.steps[0]?.locators).toHaveLength(2);
    expect(decoded.steps[0]?.args.__risk).toBe("read");
  });

  it("replays an unchanged run with zero model calls", async () => {
    const script = makeReplayScript(summary(), [step(0), step(1)], {
      at: "2026-11-17T12:01:00.000Z",
    });
    let modelCalls = 0;
    const result = await replayScript(
      script,
      { customer_id: "42" },
      {
        execute: async () => true,
        modelRecover: async () => {
          modelCalls += 1;
          return null;
        },
      },
    );
    expect(result.passed).toBe(true);
    expect(result.steps.map((entry) => entry.index)).toEqual([0, 1]);
    expect(result.modelCalls).toBe(0);
    expect(modelCalls).toBe(0);
    expect(result.script.steps[0]?.args.url).toBe("https://fixture.test/form?customer=42");
  });

  it("diverges on a changed step, uses the next locator, and self-heals the manual", async () => {
    const script = makeReplayScript(summary(), [step(0)], { at: "2026-11-17T12:01:00.000Z" });
    const result = await replayScript(
      script,
      {},
      {
        execute: async (_step, locator) => locator?._tag === "RoleName",
        modelRecover: async () => {
          throw new Error("the model must stay out of locator healing");
        },
      },
    );
    expect(result.divergedAt).toBe(0);
    expect(result.healedAt).toBe(0);
    expect(result.modelCalls).toBe(0);
    expect(result.script.version).toBe(2);
    expect(result.script.steps[0]?.locators[0]?._tag).toBe("RoleName");
    expect(result.edits[0]).toMatchObject({ section: "Gotchas", fromTakeover: false });
    const manual = applyManualEdit(emptyManual("https://fixture.test"), result.edits[0]!);
    expect(renderManual(manual)).toContain("next-locator");
  });

  it("marks a run changed when no healing ladder rung verifies", async () => {
    const script = makeReplayScript(summary(), [step(0)]);
    const result = await replayScript(script, {}, { execute: async () => false });
    expect(result).toMatchObject({ passed: false, divergedAt: 0, healedAt: null, modelCalls: 0 });
  });
});

describe("receipts, scrubbing and SOP drafts", () => {
  it("lists writes, token cost, cache hit rate and undo coverage", () => {
    const usage: ModelUsage = {
      providerInstanceId: "pi" as ModelUsage["providerInstanceId"],
      model: "morph/morph-dsv41flash-1017",
      inputTokens: 8_000,
      cachedInputTokens: 7_000,
      outputTokens: 900,
      calls: 2,
      ceilingHitRate: null,
    };
    const records = [
      step(0, {
        action: { ...action(0), argsRedacted: { ...action(0).argsRedacted, modelUsage: usage } },
      }),
      step(1, {
        action: action(1, "submit"),
        undo: { _tag: "Url", tabId: "tab-1" as never, url: "https://fixture.test/form" },
      }),
    ];
    const finished = summary({ state: "finished", finishedAt: "2026-11-17T12:03:00.000Z" });
    const receipt = makeRunReceipt({ summary: finished, steps: records });
    expect(receipt).toMatchObject({
      verification: { passed: 2, failed: 0, unchecked: 0 },
      canMakeReplay: true,
      canMakeSop: true,
    });
    expect(receipt.writes[0]).toMatchObject({ risk: "submit", undoable: true });
    expect(receipt.usage[0]).toMatchObject({
      inputTokens: 8_000,
      cachedInputTokens: 7_000,
      ceilingHitRate: 0.875,
    });
    const position = scrubToStep(finished, records, 2);
    expect(position).toMatchObject({ stepNumber: 2, screenshotPath: "after-1.png" });
    expect(position.step?.index).toBe(1);
    expect(sopDraftFromRun(finished, receipt, records)).toMatchObject({
      title: "Create the fixture",
      team: "apps",
    });
  });
});

describe("durable runs and corrections", () => {
  it("resumes after a kill at the verified cursor and refuses a changed postcondition", async () => {
    const run = summary();
    const checkpoint = checkpointAfterStep(run, null, step(0), "https://fixture.test/form");
    expect(checkpoint.planCursor).toBe(1);
    expect(await resumeDecision(checkpoint, async () => true)).toEqual({
      _tag: "Resume",
      cursor: 1,
    });
    expect(await resumeDecision(checkpoint, async () => false)).toEqual({
      _tag: "Changed",
      cursor: 1,
    });
  });

  it("records a takeover correction as a manual edit", () => {
    const correction = takeoverCorrection(
      "https://fixture.test",
      "run-fixture" as AgentRunId,
      "Use Save draft before Publish; the owner rejected the direct publish action.",
    );
    const manual = applyManualEdit(emptyManual("https://fixture.test"), correction);
    expect(manual.edits[0]).toMatchObject({ fromTakeover: true, sourceRunId: "run-fixture" });
    expect(manual.sections.find((section) => section.section === "Gotchas")?.text).toContain(
      "Save draft",
    );
  });
});

describe("model routing", () => {
  it("uses DeepSeek for routine work, Kimi for judgment and no model for replay", () => {
    expect(route("act")).toMatchObject({ model: "morph/morph-dsv41flash-1017" });
    expect(route("judge")).toMatchObject({ model: "morph/morph-kimik31" });
    expect(route("replay")).toEqual({ _tag: "NoModel" });
  });

  it("honors persona pins and diverts Kimi when the shared budget is spent", () => {
    const pinned = { _tag: "Model", providerInstanceId: "pi", model: "persona/model" } as const;
    expect(
      routeStep(
        { kind: "plan", personaId: "persona" as never, callerHasVision: false },
        { plan: pinned as never },
      ),
    ).toEqual(pinned);
    expect(
      routeKimiWithinBudget(route("plan"), {
        ownUncachedInputLastMinute: 24_290,
        ownOutputLastMinute: 0,
        otherSessionsUncachedInput: 0,
      }),
    ).toMatchObject({ model: "morph/morph-dsv41flash-1017" });
  });

  it("paces from Morph rate headers, including zero remaining and Retry-After", () => {
    const choice = route("plan");
    const model = choice._tag === "Model" ? choice.model : "";
    const state = readMorphRateState(model, {
      "x-ratelimit-remaining-tokens": "0",
      "x-ratelimit-reset-tokens": "2.5",
      "retry-after": "3",
    });
    expect(paceFromRateState(choice, state, 100)).toEqual({ choice, waitMs: 3_000 });
  });
});
