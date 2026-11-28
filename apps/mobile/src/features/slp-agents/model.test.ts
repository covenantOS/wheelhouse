import { expect, it } from "vite-plus/test";

import {
  EMPTY_DRAFT,
  answerFor,
  answerReady,
  approvedCount,
  formAnswer,
  formFields,
  formReady,
  initialBatchRows,
  numberAnswer,
  setBatchVerdict,
} from "./model";

it("keeps the leading zeros of a typed code", () => {
  expect(numberAnswer("012345")).toBe("012345");
  expect(numberAnswer("42")).toBe(42);
  expect(numberAnswer("")).toBeNull();
});

it("builds the answer each kind sends", () => {
  const multiple = {
    _tag: "Choice",
    options: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
    multiple: true,
  } as const;
  expect(answerFor(multiple, { ...EMPTY_DRAFT, selected: ["a", "b"] })).toEqual(["a", "b"]);
  expect(answerFor({ ...multiple, multiple: false }, { ...EMPTY_DRAFT, selected: ["b"] })).toBe(
    "b",
  );
  expect(
    answerFor({ _tag: "PickFile", extensions: [] }, { ...EMPTY_DRAFT, path: " /tmp/a.pdf " }),
  ).toBe("/tmp/a.pdf");
  expect(answerFor({ _tag: "Review", view: "diff", content: {} }, EMPTY_DRAFT)).toBe("approved");
  expect(
    answerFor({ _tag: "Review", view: "diff", content: {} }, { ...EMPTY_DRAFT, note: "shorter" }),
  ).toBe("changes: shorter");
  expect(
    answerFor({ _tag: "Number", min: null, max: null }, { ...EMPTY_DRAFT, number: "0042" }),
  ).toBe("0042");
});

it("waits for what each kind needs before it enables Answer", () => {
  expect(answerReady({ _tag: "Text", multiline: false }, EMPTY_DRAFT)).toBe(false);
  expect(answerReady({ _tag: "Text", multiline: false }, { ...EMPTY_DRAFT, text: "hi" })).toBe(
    true,
  );
  expect(answerReady({ _tag: "PickTab" }, EMPTY_DRAFT)).toBe(false);
  expect(answerReady({ _tag: "PickTab" }, { ...EMPTY_DRAFT, selected: ["t1"] })).toBe(true);
  const schema = {
    properties: { job: { title: "Job" }, hours: { type: "number" } },
    required: ["job"],
  };
  const fields = formFields(schema);
  expect(formReady(fields, {})).toBe(false);
  expect(formAnswer(fields, { job: "J-1", hours: "2.5" })).toEqual({ job: "J-1", hours: 2.5 });
});

it("counts an edited row as sent and a skipped row as left out", () => {
  const rows = initialBatchRows({
    _tag: "ApproveBatch",
    rows: Array.from({ length: 40 }, (_, index) => ({
      id: `row-${index + 1}`,
      title: `Row ${index + 1}`,
      preview: "x",
      risk: "people" as const,
    })),
  });
  const next = setBatchVerdict(setBatchVerdict(rows, "row-1", "skip"), "row-2", "edit", "changed");
  expect(approvedCount(next)).toBe(39);
  expect(next[1]).toMatchObject({ verdict: "edit", edited: "changed" });
});
