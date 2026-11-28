import { describe, expect, it } from "vite-plus/test";

import { mergeSchemaInto } from "./jsonSchema.ts";
import {
  disclosableFields,
  approvedSchema,
  OUTPUT_STRING_MAX,
  projectDisclosed,
  projectionCovers,
  undisclosedResult,
} from "./outputPolicy.ts";

const OPAQUE = "Zk9xR2tLm3PqW8vTn5YcHs2JdFb7AeUg";
const STRIPE = "sk_live_51HxQ2abcDEF";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl";

const flat = (value: unknown) => JSON.stringify(value);

describe("undisclosedResult", () => {
  it("hands back only the status class and whether the call succeeded", () => {
    expect(undisclosedResult(200)).toEqual({
      status: 200,
      outcome: "succeeded",
      statusClass: "2xx",
    });
    expect(undisclosedResult(204)).toEqual({
      status: 200,
      outcome: "succeeded",
      statusClass: "2xx",
    });
    expect(undisclosedResult(404)).toEqual({ status: 400, outcome: "failed", statusClass: "4xx" });
    expect(undisclosedResult(503)).toEqual({ status: 500, outcome: "failed", statusClass: "5xx" });
  });

  it("is the same for any two responses of one class", () => {
    expect(undisclosedResult(201)).toEqual(undisclosedResult(299));
    expect(undisclosedResult(401)).toEqual(undisclosedResult(499));
  });
});

describe("approvedSchema", () => {
  it("is null when nothing is approved and otherwise describes only approved fields", () => {
    expect(approvedSchema([])).toBeNull();
    expect(
      approvedSchema([
        { path: "total", type: "integer" },
        { path: "items[].name", type: "string" },
      ]),
    ).toEqual({
      type: "object",
      properties: {
        total: { type: "integer" },
        items: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" } } },
        },
      },
    });
  });
});

describe("projectionCovers", () => {
  const fields = [
    { path: "total", type: "integer" as const },
    { path: "items[].name", type: "string" as const },
  ];

  it("holds only when every approved field came back", () => {
    expect(projectionCovers(fields, { total: 1, items: [{ name: "Ada" }] })).toBe(true);
    expect(projectionCovers(fields, { total: 1, items: [] })).toBe(false);
    expect(projectionCovers(fields, { items: [{ name: "Ada" }] })).toBe(false);
  });
});

describe("projectDisclosed", () => {
  it("returns only the fields Will approved, with the approved types", () => {
    const body = {
      value: "hunter",
      id: "shortsecret",
      total: 3,
      items: [{ name: "Ada", email: "ada@example.com" }],
    };
    const out = projectDisclosed(
      [
        { path: "total", type: "integer" },
        { path: "items[].name", type: "string" },
      ],
      body,
    );
    expect(out).toEqual({ total: 3, items: [{ name: "Ada" }] });
  });

  it("discloses nothing for an empty policy", () => {
    expect(projectDisclosed([], { value: "hunter" })).toEqual({});
  });

  it("drops an approved field whose value has another type", () => {
    expect(projectDisclosed([{ path: "total", type: "integer" }], { total: "lots" })).toEqual({});
  });

  it("still scrubs tokens and caps length in approved strings", () => {
    const out = projectDisclosed(
      [
        { path: "note", type: "string" },
        { path: "code", type: "string" },
        { path: "long", type: "string" },
      ],
      {
        note: `call with Bearer ${OPAQUE} and ${STRIPE} or ${JWT}`,
        code: OPAQUE,
        long: "word ".repeat(400),
      },
    ) as Record<string, string>;
    for (const secret of [OPAQUE, STRIPE, JWT]) expect(flat(out)).not.toContain(secret);
    expect(out["code"]).toBeUndefined();
    expect(out["long"]!.length).toBeLessThanOrEqual(OUTPUT_STRING_MAX + 1);
  });

  it("never discloses a secret-named key or a form field named as a secret", () => {
    const out = projectDisclosed(
      [
        { path: "password", type: "string" },
        { path: "fields[].value", type: "string" },
      ],
      { password: "hunter2", fields: [{ name: "password", value: "hunter2" }] },
    );
    expect(flat(out)).not.toContain("hunter2");
  });
});

describe("disclosableFields", () => {
  it("lists named leaf fields with types, leaving out placeholder and secret-named keys", () => {
    const schema = mergeSchemaInto(null, {
      total: 1,
      items: [{ name: "", "{k-0badcafe}": "" }],
      token: "",
    });
    expect(disclosableFields(schema as never)).toEqual([
      { path: "total", type: "integer" },
      { path: "items[].name", type: "string" },
    ]);
  });
});
