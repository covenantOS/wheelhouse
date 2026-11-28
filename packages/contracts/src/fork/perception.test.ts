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
import { EventSubscription, PageMap, SpaceReadInput, WaitEventResult } from "./perception.ts";

describe("perception", () => {
  it("round-trips a page map, a subscription and wait results", () => {
    roundTrip(PageMap, {
      url: "https://app.towbook.com/jobs",
      pathTemplate: "/jobs",
      structureHash: "c".repeat(64),
      kind: "list",
      title: "Jobs",
      entities: [
        {
          type: "LocalBusiness",
          name: "Kincaid Electric",
          source: "schema.org",
          fields: { telephone: "813" },
        },
      ],
      tables: [{ ref: "t1", headers: ["Job", "Status"], rowCount: 24 }],
      forms: [
        {
          ref: "f1",
          name: "Search",
          fields: [
            {
              ref: "e3",
              label: "Search",
              type: "search",
              required: false,
              autocomplete: null,
              secret: false,
            },
          ],
        },
      ],
      actions: [{ ref: "e9", label: "New job", risk: "submit" }],
      pagination: { current: 1, total: 3 },
      signedIn: true,
      siteTools: ["ep-1"],
      manualExcerpt: null,
      tokenEstimate: 640,
      builtAt: "2026-11-17T12:00:00.000Z",
    });
    roundTrip(EventSubscription, {
      id: "sub-1",
      owner: "thread:t1",
      source: {
        _tag: "Network",
        tabId: "tab-1",
        pathTemplate: "/api/upload",
        field: "status",
        equals: "done",
      },
      deliver: "wake",
      createdAt: "2026-11-17T12:00:00.000Z",
    });
    roundTrip(WaitEventResult, { _tag: "TimedOut" });
  });

  it("caps how many sleeping tabs a space read wakes", () => {
    roundTrip(SpaceReadInput, { space: null, question: "price", wake: 6 });
    rejects(SpaceReadInput, { space: null, question: null, wake: 7 });
  });
});
