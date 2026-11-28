import { describe, expect, it } from "vite-plus/test";

import { PAGE_MAP_MAX_TOKENS } from "@t3tools/contracts";

import { actionsFromAxTree, buildPageMap, estimateTokens, type PageExtract } from "./buildMap.ts";

const baseExtract = (over: Partial<PageExtract> = {}): PageExtract => ({
  kind: {},
  entities: [],
  tables: [],
  forms: [],
  pagination: null,
  signedIn: null,
  meta: { description: null, ogType: null, siteName: null },
  signature: "",
  navLinks: 0,
  searchBoxes: 0,
  headingText: "",
  listItems: 0,
  ...over,
});

const AX = `
- banner
- navigation "Main"
  - link "Home" [ref=e1]
  - link "Contacts" [ref=e2]
- main
  - heading "Contacts"
  - searchbox "Search contacts" [ref=e3]
  - button "New contact" [ref=e4]
  - table
- complementary
`;

const build = (over: Partial<Parameters<typeof buildPageMap>[0]> = {}) =>
  buildPageMap({
    url: "https://app.example.com/contacts",
    title: "Contacts — Example",
    accessibilityTree: AX,
    extract: baseExtract(),
    siteToolIds: [],
    manualExcerpt: null,
    builtAt: "2026-11-11T00:00:00.000Z",
    ...over,
  });

describe("buildPageMap", () => {
  it("maps AX interactive lines into risk-classed actions", () => {
    const map = build();
    const refs = map.actions.map((action) => action.ref);
    expect(refs).toEqual(expect.arrayContaining(["e1", "e2", "e3", "e4"]));
    expect(map.actions.every((action) => action.risk !== undefined)).toBe(true);
  });

  it("stays under the token budget on a plain page", () => {
    const map = build();
    expect(map.tokenEstimate).toBeLessThanOrEqual(PAGE_MAP_MAX_TOKENS);
    expect(estimateTokens(map)).toBe(map.tokenEstimate);
  });

  const fixtures: ReadonlyArray<{ name: string; input: Parameters<typeof build>[0] }> = [
    {
      name: "dense table page",
      input: {
        extract: baseExtract({
          kind: { list: 6 },
          tables: Array.from({ length: 8 }, (_, i) => ({
            ref: `tbl${i}`,
            headers: Array.from({ length: 10 }, (_, h) => `Column header ${h} with a long label`),
            rowCount: 500,
          })),
          signature: "table,tbody,tr,td".repeat(10),
        }),
      },
    },
    {
      name: "long form page",
      input: {
        extract: baseExtract({
          kind: { form: 8 },
          forms: Array.from({ length: 8 }, (_, i) => ({
            ref: `form${i}`,
            name: `Form number ${i} with a fairly long descriptive name for the fixture`,
            fields: Array.from({ length: 16 }, (_, f) => ({
              ref: `f${i}e${f}`,
              label: `Field ${f} label that goes on and on to bulk the JSON out quite a bit`,
              type: "text",
              required: f % 2 === 0,
              autocomplete: "email",
              secret: f === 3,
            })),
          })),
        }),
      },
    },
    {
      name: "entity-heavy article",
      input: {
        extract: baseExtract({
          kind: { article: 4 },
          entities: Array.from({ length: 8 }, (_, i) => ({
            type: "Article",
            name: `Entity ${i} ${"x".repeat(400)}`,
            source: "schema.org",
            fields: Object.fromEntries(
              Array.from({ length: 12 }, (_, k) => [`field${k}`, "y".repeat(900)]),
            ),
          })),
        }),
      },
    },
    {
      name: "big manual excerpt",
      input: { manualExcerpt: "manual\n".repeat(2_000).slice(0, 8_000) },
    },
    {
      name: "huge AX tree",
      input: {
        accessibilityTree: Array.from(
          { length: 400 },
          (_, i) => `  - button "Action button number ${i} does a thing" [ref=e${i}]`,
        ).join("\n"),
      },
    },
    {
      name: "kitchen sink",
      input: {
        accessibilityTree: AX.repeat(30),
        extract: baseExtract({
          kind: { app: 9 },
          entities: Array.from({ length: 8 }, (_, i) => ({
            type: "Product",
            name: `Product ${i} with a long long name to fill space`.repeat(3),
            source: "opengraph",
            fields: { price: "123.45", availability: "in stock and other text".repeat(10) },
          })),
          tables: Array.from({ length: 8 }, (_, i) => ({
            ref: `t${i}`,
            headers: ["a", "b", "c", "d", "e"],
            rowCount: 99,
          })),
          forms: Array.from({ length: 4 }, (_, i) => ({
            ref: `form${i}`,
            name: `Checkout form ${i}`,
            fields: Array.from({ length: 10 }, (_, f) => ({
              ref: `x${f}`,
              label: `Billing field ${f}`,
              type: "text",
              required: true,
              autocomplete: null,
              secret: false,
            })),
          })),
          pagination: { current: 2, total: 40 },
          signedIn: true,
          signature: "div,span,p,a,ul,li".repeat(20),
        }),
        siteToolIds: Array.from({ length: 24 }, (_, i) => `ep_tool_${i}` as never),
        manualExcerpt: "excerpt ".repeat(500),
      },
    },
  ];

  it.each(fixtures)(`stays under ${PAGE_MAP_MAX_TOKENS} tokens: $name`, (fixture) => {
    const map = build(fixture.input);
    expect(map.tokenEstimate).toBeLessThanOrEqual(PAGE_MAP_MAX_TOKENS);
    expect(estimateTokens(map)).toBeLessThanOrEqual(PAGE_MAP_MAX_TOKENS);
  });

  it("hashes the template plus structure so a DOM change rebuilds the cache", () => {
    const first = build();
    const moved = build({
      extract: baseExtract({ signature: "footer,main,nav" }),
    });
    expect(first.structureHash).not.toBe(moved.structureHash);
    expect(first.pathTemplate).toBe("\u27e6/contacts\u27e7");
  });
});

describe("actionsFromAxTree", () => {
  it("classifies money/people/destructive words", () => {
    const actions = actionsFromAxTree(`
      - button "Pay now" [ref=p1]
      - button "Send reply" [ref=p2]
      - button "Delete account" [ref=p3]
      - link "Docs" [ref=p4]
    `);
    const byRef = new Map(actions.map((action) => [action.ref, action.risk]));
    expect(byRef.get("p1")).toBe("money");
    expect(byRef.get("p2")).toBe("people");
    expect(byRef.get("p3")).toBe("destructive");
    expect(byRef.get("p4")).toBe("navigate");
  });
});
