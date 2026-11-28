import { expect, it } from "vite-plus/test";

import {
  DEMO_ASKS,
  fallbackLabel,
  formAnswer,
  formFields,
  formReady,
  groupByRun,
  humanCard,
  numberAnswer,
  picksOf,
} from "./model";

it("gives every ask kind a fallback so nothing blocks", () => {
  const fallbacks = DEMO_ASKS.map((pending) => fallbackLabel(pending.ask));
  expect(fallbacks).toHaveLength(10);
  expect(fallbacks.every((entry) => entry !== "")).toBe(true);
  expect(fallbacks[0]).toBe("No");
  expect(fallbacks[8]).toBe("No review note");
});

it("reads the picks the agent attached", () => {
  const pickAsk = DEMO_ASKS.find((pending) => pending.ask.kind._tag === "PickTab");
  expect(pickAsk).toBeDefined();
  const picks = picksOf(pickAsk!.ask);
  expect(picks).toHaveLength(3);
  expect(picks[0]?.label).toBe("Change order, signed");
  expect(picksOf(DEMO_ASKS[0]!.ask)).toHaveLength(0);
});

it("groups the questions of a run together", () => {
  const cards = DEMO_ASKS.map(humanCard);
  const groups = groupByRun(cards);
  expect(groups).toHaveLength(1);
  expect(groups[0]?.cards).toHaveLength(10);
  expect(groups[0]?.agent).toBe("Keystone Assistant");
});

it("maps a pending ask to a card", () => {
  const card = humanCard(DEMO_ASKS[0]!);
  expect(card.serial).toMatch(/^No\. \d{6}$/);
  expect(card.site).toBe("harborlineelectric.com");
  expect(card.timeoutMs).toBe(120_000);
  expect(card.device).toBe("browser");
  expect(card.escalated).toBe(false);
});

it("keeps the leading zeros of a typed code", () => {
  expect(numberAnswer("012345")).toBe("012345");
  expect(numberAnswer(" 2.5 ")).toBe(2.5);
  expect(numberAnswer("0")).toBe(0);
  expect(numberAnswer("")).toBeNull();
  expect(numberAnswer("abc")).toBeNull();
});

it("builds a typed form answer and waits for the required fields", () => {
  const schema = {
    type: "object",
    properties: {
      job: { type: "string", title: "Job" },
      hours: { type: "number" },
      note: { type: "string" },
    },
    required: ["job"],
  };
  const fields = formFields(schema);
  expect(fields.map((field) => [field.name, field.title, field.required])).toEqual([
    ["job", "Job", true],
    ["hours", "hours", false],
    ["note", "note", false],
  ]);
  expect(formReady(fields, { hours: "2" })).toBe(false);
  expect(formReady(fields, { job: "J-9" })).toBe(true);
  expect(formAnswer(fields, { job: "J-9", hours: "2.5", note: " " })).toEqual({
    job: "J-9",
    hours: 2.5,
  });
});

it("stops a run by its thread when the ask has no run id", () => {
  const card = humanCard({ ...DEMO_ASKS[0]!, runId: null, threadId: "thread-7" });
  const groups = groupByRun([card]);
  expect(groups[0]).toMatchObject({ runId: null, threadId: "thread-7", key: "thread-7" });
});
