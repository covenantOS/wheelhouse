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
import { CoBrowseGrant, HumanAnswer, HumanAsk, HumanPhoneRun, HumanStopInput } from "./human.ts";

const ask = {
  id: "ask-1",
  runId: "run-1",
  agent: "bot",
  question: "Send these 3 review replies?",
  kind: {
    _tag: "ApproveBatch",
    rows: [{ id: "r1", title: "Reply to Jane", preview: "Thanks, Jane!", risk: "people" }],
  },
  default: null,
  timeoutMs: 3_600_000,
  urgency: "normal",
  origin: null,
  tabId: null,
  askedAt: "2026-11-17T12:00:00.000Z",
};

describe("human", () => {
  it("round-trips asks, answers and co-browse grants", () => {
    roundTrip(HumanAsk, ask);
    roundTrip(HumanAsk, {
      ...ask,
      kind: {
        _tag: "Choice",
        options: [
          { id: "a", label: "Owner" },
          { id: "b", label: "Manager" },
        ],
        multiple: false,
      },
    });
    roundTrip(HumanAnswer, {
      askId: "ask-1",
      answeredOn: "phone",
      value: null,
      batch: [{ rowId: "r1", verdict: "edit", edited: "Thank you, Jane!" }],
      remember: "none",
      answeredAt: "2026-11-17T12:01:00.000Z",
      undoableUntil: null,
    });
    roundTrip(CoBrowseGrant, {
      id: "cob-1",
      guest: "alex@example.com",
      guestKind: "teammate",
      target: { _tag: "Space", spaceId: "space-work" },
      mode: "read",
      classes: ["read"],
      expiresAt: "2026-11-17T13:00:00.000Z",
      revokedAt: null,
    });
  });

  it("requires a bounded timeout and at least two choices", () => {
    rejects(HumanAsk, { ...ask, timeoutMs: 0 });
    rejects(HumanAsk, { ...ask, timeoutMs: 25 * 3_600_000 });
    rejects(HumanAsk, {
      ...ask,
      kind: { _tag: "Choice", options: [{ id: "a", label: "Only" }], multiple: false },
    });
  });

  it("carries picks, the phone stop and the phone run list", () => {
    const withPicks = roundTrip(HumanAsk, {
      ...ask,
      kind: { _tag: "PickTab" },
      picks: [
        { id: "tab-1", label: "Towbook" },
        { id: "tab-2", label: "Invoice 1042", detail: "app.towbook.com" },
      ],
    });
    expect(withPicks.picks).toHaveLength(2);
    roundTrip(HumanAsk, ask);
    rejects(HumanAsk, { ...ask, picks: [{ id: "", label: "x" }] });
    roundTrip(HumanStopInput, { runId: "run-1", all: false });
    roundTrip(HumanStopInput, {});
    roundTrip(HumanPhoneRun, {
      key: "lease-1",
      label: "Billing run",
      threadId: "thread-1",
      leaseId: "lease-1",
      tabId: "tab-1",
      driving: true,
      humanControl: false,
      waitingAsks: 2,
    });
    rejects(HumanPhoneRun, {
      key: "k",
      label: "l",
      threadId: null,
      leaseId: null,
      tabId: "t",
      driving: true,
      humanControl: false,
      waitingAsks: -1,
    });
  });
});
