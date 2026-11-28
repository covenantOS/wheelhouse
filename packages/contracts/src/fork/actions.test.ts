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

const rejects = (schema: Schema.ConstraintDecoder<unknown>, value: unknown) =>
  expect(() => Schema.decodeUnknownSync(schema)(value)).toThrow();
import {
  ActionOutcome,
  AgentAction,
  effectiveSpeedMode,
  Postcondition,
  StepRecord,
  UndoCapture,
} from "./actions.ts";

const sampleAction = {
  stepId: "step-1",
  runId: "run-1",
  agent: "thread:t1",
  toolName: "browser_act",
  operation: "click",
  target: { _tag: "Tab", tabId: "tab-1", origin: "https://app.towbook.com" },
  risk: "submit",
  reversibility: "reversible",
  argsRedacted: { ref: "e12" },
  preview: null,
  declaredOrigins: ["https://app.towbook.com"],
  requestedAt: "2026-11-17T12:00:00.000Z",
};

describe("actions", () => {
  it("round-trips an action and its step record", () => {
    roundTrip(AgentAction, sampleAction);
    roundTrip(StepRecord, {
      action: sampleAction,
      index: 0,
      decision: { verdict: "allow", reason: "covered-by-grant", grantId: "grant-1" },
      outcome: { _tag: "Succeeded", verification: "passed" },
      postcondition: { _tag: "UrlMatches", pattern: "/jobs/*" },
      undo: { _tag: "FormValues", tabId: "tab-1", fields: [{ locator: "#name", value: "" }] },
      network: [{ method: "POST", pathTemplate: "/api/jobs", status: 201 }],
      beforeThumbnail: null,
      afterThumbnail: "runs/run-1/step-1-after.jpg",
      speed: "normal",
      startedAt: "2026-11-17T12:00:00.000Z",
      finishedAt: "2026-11-17T12:00:01.000Z",
    });
  });

  it("round-trips every postcondition, outcome and undo shape", () => {
    roundTrip(Postcondition, { _tag: "Judge", claim: "the page shows a success message" });
    roundTrip(Postcondition, {
      _tag: "KeystoneValue",
      tool: "flow_get_task",
      args: { id: "TTS-0042" },
      field: "status",
      equals: "done",
    });
    roundTrip(ActionOutcome, { _tag: "Refused", reason: "money-always-asks" });
    roundTrip(ActionOutcome, { _tag: "Stopped" });
    roundTrip(UndoCapture, { _tag: "Steps", steps: ["Cancel the order in the vendor portal"] });
  });

  it("rejects an unknown risk class", () => {
    rejects(AgentAction, { ...sampleAction, risk: "spicy" });
  });

  it("raises the speed floor for risky actions", () => {
    expect(effectiveSpeedMode("lightning", "read", false)).toBe("lightning");
    expect(effectiveSpeedMode("quick", "submit", true)).toBe("quick");
    expect(effectiveSpeedMode("quick", "submit", false)).toBe("careful");
    expect(effectiveSpeedMode("lightning", "money", true)).toBe("careful");
    expect(effectiveSpeedMode("step", "people", true)).toBe("step");
  });
});
