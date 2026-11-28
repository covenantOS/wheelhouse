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
import { WHEELHOUSE_AREAS } from "./areas.ts";
import {
  BOOSTS_AREA,
  Boost,
  BoostWriteInput,
  SemanticHistoryQuery,
  TIDY_AREA,
  TidyApplyResult,
  TidyProposal,
  TidyUndoEntry,
  WARMUP_AREA,
  WarmupCandidate,
} from "./history.ts";

describe("history", () => {
  it("round-trips queries, tidy proposals, warmup candidates and boosts", () => {
    roundTrip(SemanticHistoryQuery, { query: "that roofing site with the blue header", limit: 10 });
    roundTrip(TidyProposal, {
      changes: [
        { _tag: "Rename", itemId: "item-1", title: "Towbook jobs" },
        { _tag: "Group", folderTitle: "Kincaid", itemIds: ["item-2", "item-3"] },
        { _tag: "Archive", itemIds: ["item-4"] },
      ],
      proposedAt: "2026-11-17T12:00:00.000Z",
    });
    roundTrip(WarmupCandidate, { itemId: "item-2", score: 0.8, reason: "hover" });
    roundTrip(Boost, {
      id: "boost-1",
      origin: "https://news.ycombinator.com",
      name: "Wider",
      css: "body{max-width:none}",
      js: null,
      enabled: true,
      author: "agent",
      updatedAt: "2026-11-17T12:00:00.000Z",
    });
  });

  it("round-trips tidy undo entries and the applied batch", () => {
    const entry = {
      itemId: "item-2",
      customTitle: null,
      parentId: "item-9",
      kind: "pinned",
      spaceId: "space-1",
      archived: false,
      createdFolderId: "item-9",
    };
    roundTrip(TidyUndoEntry, entry);
    roundTrip(TidyApplyResult, { applied: 2, undo: [entry] });
    roundTrip(BoostWriteInput, {
      origin: "https://news.ycombinator.com",
      name: "Wider",
      css: "body{max-width:none}",
      js: null,
    });
  });

  it("exposes tidy undo, warmup and boost write on their areas", () => {
    expect(Object.keys(TIDY_AREA.methods)).toEqual(["propose", "apply", "undo"]);
    expect(Object.keys(WARMUP_AREA.methods)).toEqual(["candidates", "warm"]);
    expect(Object.keys(BOOSTS_AREA.methods)).toEqual(["list", "write", "setEnabled"]);
    for (const spec of [TIDY_AREA, WARMUP_AREA, BOOSTS_AREA]) {
      expect(WHEELHOUSE_AREAS).toContain(spec.area);
    }
  });

  it("rejects a group of one and an oversized query limit", () => {
    rejects(TidyProposal, {
      changes: [{ _tag: "Group", folderTitle: "x", itemIds: ["item-1"] }],
      proposedAt: "x",
    });
    rejects(SemanticHistoryQuery, { query: "x", limit: 101 });
  });
});
