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
  BrowserSecretRef,
  KEYSTONE_SESSION_VAULT_ROUTES,
  OtpSiteSettings,
  parseSecretRef,
  SECRET_JOB_ROUTES,
  SECRETS_AREA,
  SecretFillResult,
  SecretJob,
  SecretJobResult,
  SealedSessionEnvelope,
  SessionCheckinRequest,
  SessionCheckinResult,
  SessionCheckoutRequest,
  SessionCheckoutResult,
  SessionVaultEntry,
} from "./secrets.ts";

const decodeSecretRef = Schema.decodeSync(BrowserSecretRef);
const SHA = "a".repeat(64);
const envelope = {
  algorithm: "x25519-hkdf-sha256+aes-256-gcm",
  client: "kincaid-electric",
  site: "app.towbook.com",
  version: 3,
  nonce: "AAECAwQFBgcICQoL",
  ciphertext: "c2VhbGVk",
  ciphertextSha256: SHA,
  wrappedKeys: [{ deviceKeyId: "dev-pc", ephemeralPublicKey: "ZXBo", wrappedKey: "d3JhcA==" }],
  sealedBy: "dev-pc",
  sealedAt: "2026-11-17T12:00:00.000Z",
};

describe("secrets", () => {
  it("parses secret references and rejects other shapes", () => {
    const ref = decodeSecretRef("cred:https://app.towbook.com#demo@example.com");
    expect(parseSecretRef(ref)).toEqual({
      kind: "cred",
      origin: "https://app.towbook.com",
      username: "demo@example.com",
    });
    rejects(BrowserSecretRef, "keystone:kincaid/towbook");
    rejects(BrowserSecretRef, "cred:https://app.towbook.com");
  });

  it("round-trips the session vault checkout and check-in", () => {
    roundTrip(SealedSessionEnvelope, envelope);
    roundTrip(SessionCheckoutRequest, {
      client: "kincaid-electric",
      site: "app.towbook.com",
      deviceKeyId: "dev-pc",
      purpose: "pull open jobs",
      leaseMs: 1_800_000,
    });
    roundTrip(SessionCheckoutResult, {
      _tag: "CheckedOut",
      lease: {
        leaseId: "lease-1",
        client: "kincaid-electric",
        site: "app.towbook.com",
        baseVersion: 3,
        deviceKeyId: "dev-pc",
        grantedAt: "2026-11-17T12:00:00.000Z",
        expiresAt: "2026-11-17T12:30:00.000Z",
      },
      envelope,
    });
    roundTrip(SessionCheckoutResult, {
      _tag: "NeedsApproval",
      approvers: ["will", "daniel"],
      requestId: "req-9",
    });
    roundTrip(SessionCheckinRequest, {
      leaseId: "lease-1",
      baseVersion: 3,
      envelope: { ...envelope, version: 4 },
    });
    roundTrip(SessionCheckinResult, { _tag: "VersionConflict", currentVersion: 5 });
    roundTrip(SessionVaultEntry, {
      client: "kincaid-electric",
      site: "app.towbook.com",
      version: 4,
      sizeBytes: 18_220,
      ciphertextSha256: SHA,
      updatedAt: "2026-11-17T12:31:00.000Z",
      updatedBy: "demo@example.com",
      lease: null,
    });
  });

  it("refuses leases past the cap and envelopes with no wrapped key", () => {
    rejects(SessionCheckoutRequest, {
      client: "kincaid-electric",
      site: "app.towbook.com",
      deviceKeyId: "dev-pc",
      purpose: "x",
      leaseMs: 5 * 3_600_000,
    });
    rejects(SealedSessionEnvelope, { ...envelope, wrappedKeys: [] });
    rejects(SealedSessionEnvelope, { ...envelope, ciphertext: "not base64!" });
  });

  it("round-trips the 2FA settings with an inbox, a pattern and an SMS route", () => {
    const base = {
      origin: "https://app.towbook.com",
      enabled: true,
      order: ["totp", "email", "sms", "human"],
      emailSenderDomain: "towbook.com",
      emailInbox: "codes@favor.test",
      messagePattern: "Towbook code: (?<code>\\d{6})",
    };
    roundTrip(OtpSiteSettings, {
      ...base,
      sms: { provider: "quo", phoneNumberId: "PN123", participants: ["+15555550123", "32665"] },
    });
    roundTrip(OtpSiteSettings, {
      ...base,
      sms: {
        provider: "twilio",
        client: "kincaid-electric",
        toNumber: "+15555550100",
        senders: ["+15555550123"],
      },
    });
    roundTrip(OtpSiteSettings, { ...base, emailInbox: null, messagePattern: null, sms: null });
    rejects(OtpSiteSettings, { ...base, emailInbox: "not an address", sms: null });
    rejects(OtpSiteSettings, { ...base, messagePattern: "x".repeat(513), sms: null });
    rejects(OtpSiteSettings, {
      ...base,
      sms: {
        provider: "twilio",
        client: "kincaid-electric",
        toNumber: "+15555550100",
        senders: [],
      },
    });
    rejects(OtpSiteSettings, {
      ...base,
      sms: { provider: "quo", phoneNumberId: "PN1", participants: ["call me"] },
    });
  });

  it("reports a page that moved during a fill", () => {
    roundTrip(SecretFillResult, { filled: false, reason: "page-moved" });
    rejects(SecretFillResult, { filled: false, reason: "value-was-hunter2" });
  });

  it("round-trips the broker job wire and keeps the device and import routes", () => {
    roundTrip(SecretJob, {
      _tag: "otpCode",
      id: "j1",
      tabId: "tab-1",
      origin: "https://acme.test",
      code: "123456",
    });
    roundTrip(SecretJob, { _tag: "refs", id: "j2", origin: "https://acme.test" });
    roundTrip(SecretJobResult, { id: "j1", ok: false, reason: "page-moved", detail: { tries: 2 } });
    rejects(SecretJob, { _tag: "nope", id: "j3" });
    expect(KEYSTONE_SESSION_VAULT_ROUTES.devices).toBe("/v1/session-vault/devices");
    expect(SECRET_JOB_ROUTES.claim).toBe("/api/slp-browser/secrets/jobs");
    expect(SECRETS_AREA.methods.importTotp.input).toBeDefined();
  });
});
