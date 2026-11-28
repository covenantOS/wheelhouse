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
  AgentKey,
  AgentRunId,
  ClientSlug,
  OriginPattern,
  originMatches,
  SiteHost,
} from "./agentIds.ts";

const decodeOriginPattern = Schema.decodeSync(OriginPattern);

describe("agentIds", () => {
  it("round-trips ids, keys and scopes", () => {
    roundTrip(AgentRunId, "run_01HZX");
    roundTrip(AgentKey, "thread:abc-123");
    roundTrip(AgentKey, "bot");
    roundTrip(ClientSlug, "kincaid-electric");
    roundTrip(SiteHost, "app.towbook.com");
    roundTrip(OriginPattern, "https://*.towbook.com");
  });

  it("rejects malformed values", () => {
    rejects(AgentKey, "somebody");
    rejects(ClientSlug, "Kincaid Electric");
    rejects(OriginPattern, "*");
    rejects(OriginPattern, "https://mail.google.com/inbox");
    rejects(AgentRunId, "has space");
  });

  it("matches origin patterns without covering the parent domain", () => {
    const pattern = decodeOriginPattern("https://*.towbook.com");
    expect(originMatches(pattern, "https://app.towbook.com")).toBe(true);
    expect(originMatches(pattern, "https://towbook.com")).toBe(false);
    expect(originMatches(pattern, "http://app.towbook.com")).toBe(false);
    expect(originMatches(pattern, "https://app.towbook.com.evil.test")).toBe(false);
    const exact = decodeOriginPattern("https://mail.google.com");
    expect(originMatches(exact, "https://mail.google.com")).toBe(true);
    expect(originMatches(exact, "https://docs.google.com")).toBe(false);
  });
});
