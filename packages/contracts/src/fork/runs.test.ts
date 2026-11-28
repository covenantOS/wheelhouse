import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

const roundTrip = <S extends Schema.ConstraintCodec<unknown, unknown>>(
  schema: S,
  value: unknown,
) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
  return decoded;
};

import {
  cacheCeilingHitRate,
  ReplayScript,
  RunCheckpoint,
  RunReceipt,
  RunSummary,
} from "./runs.ts";

describe("runs", () => {
  it("round-trips a run, its receipt, a replay script and a checkpoint", () => {
    roundTrip(RunSummary, {
      runId: "run-1",
      parentRunId: null,
      title: "Answer GBP reviews",
      agent: "bot",
      personaId: "outreach",
      machine: "lewis",
      environmentId: "env-lewis",
      threadId: null,
      state: "waiting-on-human",
      resumesAt: null,
      declaredOrigins: ["https://business.google.com"],
      plan: [
        {
          index: 0,
          title: "Open reviews",
          target: { _tag: "Keystone", tool: "gbp_reviews", client: "kincaid-electric" },
          postcondition: null,
          status: "done",
          verification: "unchecked",
        },
      ],
      stepCount: 1,
      preludeHash: "b".repeat(64),
      preludeChanged: false,
      usage: [
        {
          providerInstanceId: "pi",
          model: "morph/morph-dsv41flash-1017",
          inputTokens: 5_000,
          cachedInputTokens: 4_608,
          outputTokens: 300,
          calls: 2,
          ceilingHitRate: 0.93,
        },
      ],
      startedAt: "2026-11-17T12:00:00.000Z",
      finishedAt: null,
    });
    roundTrip(RunReceipt, {
      runId: "run-1",
      writes: [
        {
          stepId: "step-1",
          risk: "submit",
          reversibility: "reversible",
          summary: "Set job status to Dispatched",
          before: "Open",
          after: "Dispatched",
          undoable: true,
        },
      ],
      screenshots: [],
      links: ["https://app.towbook.com/jobs/1"],
      verification: { passed: 1, failed: 0, unchecked: 0 },
      usage: [],
      durationMs: 4_200,
      manualCorrections: [],
      canMakeReplay: true,
      canMakeSop: true,
    });
    roundTrip(ReplayScript, {
      id: "script-1",
      version: 2,
      origin: "https://app.towbook.com",
      intent: "dispatch job {job}",
      slots: ["job"],
      steps: [
        {
          toolName: "browser_act",
          operation: "click",
          locators: [
            { _tag: "AriaRef", ref: "e12" },
            { _tag: "RoleName", role: "button", name: "Dispatch" },
          ],
          args: {},
          expectUrl: "/jobs/*",
          expectAnchorHash: null,
          postcondition: null,
        },
      ],
      sourceRunId: "run-1",
      createdAt: "2026-11-17T12:00:00.000Z",
    });
    roundTrip(RunCheckpoint, {
      runId: "run-1",
      planCursor: 3,
      variables: { job: "1" },
      url: "https://app.towbook.com/jobs/1",
      lastPageMapHash: null,
      savedAt: "2026-11-17T12:00:00.000Z",
    });
  });

  it("computes the cache ceiling from 512-token blocks", () => {
    expect(cacheCeilingHitRate(5_000, 0)).toBeCloseTo(4_608 / 5_000);
    expect(cacheCeilingHitRate(511, 100)).toBe(0);
    expect(cacheCeilingHitRate(0, 0)).toBe(0);
  });
});
