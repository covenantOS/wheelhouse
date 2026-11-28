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
  CapturedHeader,
  SITE_TOOLS_AREA,
  SiteCallInput,
  SiteEndpoint,
  SiteEndpointReview,
  SiteReviewOutcome,
  SiteSkill,
  SiteToolsStatus,
} from "./siteTools.ts";

const decodeCapturedHeader = Schema.decodeUnknownSync(CapturedHeader);

const endpoint = {
  id: "ep-1",
  origin: "https://app.gohighlevel.com",
  name: "ghl.searchContacts",
  description: "Search contacts by name or phone",
  method: "GET",
  pathTemplate: "/contacts/search",
  querySchema: { type: "object", properties: { q: { type: "string" } } },
  bodySchema: null,
  responseSchema: { type: "object" },
  headers: [{ name: "authorization", source: "localStorage", sourceKey: "token" }],
  risk: "read",
  riskOverriddenByWill: false,
  verification: { status: "verified", verifiedAt: "2026-11-17T12:00:00.000Z" },
  observedCount: 7,
  updatedAt: "2026-11-17T12:00:00.000Z",
};

describe("siteTools", () => {
  it("round-trips endpoints, calls and skills", () => {
    roundTrip(SiteEndpoint, endpoint);
    roundTrip(SiteCallInput, { tool: "ghl.searchContacts", args: { q: "Kincaid" } });
    roundTrip(SiteSkill, {
      origin: "https://app.gohighlevel.com",
      version: 1,
      manual: "## Map\n",
      endpoints: [endpoint],
      replayScripts: [],
      scope: { _tag: "Clients", clients: ["kincaid-electric"] },
    });
  });

  it("captured headers carry a source, never a value field", () => {
    const decoded = decodeCapturedHeader({
      name: "x-csrf-token",
      source: "csrfMeta",
      sourceKey: "csrf-token",
      value: "secret",
    });
    expect(decoded).not.toHaveProperty("value");
    rejects(SiteEndpoint, { ...endpoint, method: "TRACE" });
  });

  it("round-trips the capture status and Will's review", () => {
    roundTrip(SiteToolsStatus, { taught: true });
    const review = {
      endpoint,
      unnamed: [
        { placeholder: "{w-1a2b3c4d}", kind: "segment", where: ["path"] },
        { placeholder: "{k-5e6f7a8b}", kind: "key", where: ["query", "response"] },
      ],
      markedRead: true,
      fields: [{ path: "contacts[].name", type: "string" }],
      disclosure: [{ path: "contacts[].name", type: "string" }],
    };
    roundTrip(SiteEndpointReview, review);
    roundTrip(SiteReviewOutcome, { ok: true, renamed: 2 });
    roundTrip(SiteReviewOutcome, {
      ok: false,
      reason: "unknown-fields",
      fields: ["contacts[].email"],
    });
    rejects(SiteEndpointReview, {
      ...review,
      unnamed: [{ placeholder: "not-a-word", kind: "key", where: ["body"] }],
    });
  });

  it("declares status and the four review methods on the siteTools area", () => {
    expect(Object.keys(SITE_TOOLS_AREA.methods)).toEqual([
      "list",
      "status",
      "teach",
      "overrideRisk",
      "review",
      "nameWord",
      "markRead",
      "setDisclosure",
    ]);
    expect(WHEELHOUSE_AREAS).toContain(SITE_TOOLS_AREA.area);
  });
});
