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
import { formatHlc, SessionVaultPullResult, SyncOp, syncOpWins, SyncPullResult } from "./sync.ts";

const decodeSyncOp = Schema.decodeSync(SyncOp);

const op = (hlc: string) =>
  decodeSyncOp({
    kind: "pinned",
    recordId: "item-1",
    field: "title",
    value: "Inbox",
    deleted: false,
    hlc,
    machine: "pc",
  });

describe("sync", () => {
  it("round-trips pulls and the vault feed", () => {
    roundTrip(SyncPullResult, {
      ops: [
        {
          kind: "space",
          recordId: "space-1",
          field: null,
          value: null,
          deleted: true,
          hlc: formatHlc(1_763_380_800_000, 1, "lewis"),
          machine: "lewis",
        },
      ],
      cursor: "c-42",
      more: false,
    });
    roundTrip(SessionVaultPullResult, {
      entries: [],
      cursor: "v-1",
      pulledAt: "2026-11-17T12:00:00.000Z",
    });
  });

  it("last writer wins by hybrid logical clock", () => {
    const older = op(formatHlc(1_763_380_800_000, 0, "pc"));
    const newer = op(formatHlc(1_763_380_800_000, 1, "pc"));
    expect(syncOpWins(newer, older)).toBe(true);
    expect(syncOpWins(older, newer)).toBe(false);
    expect(syncOpWins(older, undefined)).toBe(true);
    rejects(SyncOp, { ...older, hlc: "yesterday" });
  });
});
