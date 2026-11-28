/**
 * Secrets by reference, the 2FA relay and the Keystone sealed session vault. Values never reach
 * a model, tool result, log or audit row. Vault sessions are checked out with a lease, opened
 * locally and checked back in; Keystone stores ciphertext only.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import {
  Base64Text,
  ClientSlug,
  DeviceKeyId,
  Sha256Hex,
  SessionLeaseId,
  SiteHost,
} from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import { BrowserOrigin } from "./browser.ts";

/** `cred:<origin>#<username>` or `totp:<origin>#<username>`. Keystone-held secrets have no ref here. */
export const BrowserSecretRef = TrimmedNonEmptyString.check(
  Schema.isMaxLength(2_400),
  Schema.isPattern(/^(cred|totp):https?:\/\/[^/#\s]+#.+$/),
);
export type BrowserSecretRef = typeof BrowserSecretRef.Type;

export function parseSecretRef(ref: BrowserSecretRef): {
  readonly kind: "cred" | "totp";
  readonly origin: string;
  readonly username: string;
} {
  const colon = ref.indexOf(":");
  const hash = ref.indexOf("#", colon + 1);
  return {
    kind: ref.slice(0, colon) === "totp" ? "totp" : "cred",
    origin: ref.slice(colon + 1, hash),
    username: ref.slice(hash + 1),
  };
}

export const SecretFillInput = Schema.Struct({
  tabId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  fieldRef: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  secretRef: BrowserSecretRef,
});
export type SecretFillInput = typeof SecretFillInput.Type;

/** The only thing a model learns from a fill. */
export const SecretFillResult = Schema.Struct({
  filled: Schema.Boolean,
  reason: Schema.Literals([
    "filled",
    "origin-mismatch",
    "not-a-secret-field",
    "not-found",
    "stopped",
    "page-moved",
    "denied",
  ]),
});
export type SecretFillResult = typeof SecretFillResult.Type;

/** @public */
export const OTP_SOURCES = ["totp", "email", "sms", "human"] as const;
export const OtpSource = Schema.Literals(OTP_SOURCES);
export type OtpSource = typeof OtpSource.Type;

/** An SMS sender: an E.164 number or a short code. */
export const OtpSender = TrimmedNonEmptyString.check(
  Schema.isMaxLength(32),
  Schema.isPattern(/^(\+[1-9]\d{6,14}|\d{3,8})$/),
);
export type OtpSender = typeof OtpSender.Type;

const OtpSenders = Schema.Array(OtpSender).check(Schema.isMinLength(1), Schema.isMaxLength(10));

/** The mailbox Keystone reads a site's email codes from. */
export const OtpInboxAddress = TrimmedNonEmptyString.check(
  Schema.isMaxLength(254),
  Schema.isPattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/),
);
export type OtpInboxAddress = typeof OtpInboxAddress.Type;

/**
 * Where a site's SMS codes arrive and who may send them: Quo's conversation participants, or the
 * sender numbers and short codes a Twilio number accepts codes from.
 */
export const OtpSmsRoute = Schema.Union([
  Schema.Struct({
    provider: Schema.Literal("quo"),
    phoneNumberId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    participants: OtpSenders,
  }),
  Schema.Struct({
    provider: Schema.Literal("twilio"),
    client: ClientSlug,
    toNumber: OtpSender,
    senders: OtpSenders,
  }),
]);
export type OtpSmsRoute = typeof OtpSmsRoute.Type;

export const OtpSiteSettings = Schema.Struct({
  origin: BrowserOrigin,
  enabled: Schema.Boolean,
  order: Schema.Array(OtpSource).check(Schema.isMinLength(1)),
  emailSenderDomain: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(253))),
  emailInbox: Schema.NullOr(OtpInboxAddress),
  /** A regular expression with a `code` group for sites whose message format the default misses. */
  messagePattern: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  sms: Schema.NullOr(OtpSmsRoute),
});
export type OtpSiteSettings = typeof OtpSiteSettings.Type;

export const OtpFillInput = Schema.Struct({
  tabId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  origin: BrowserOrigin,
});
export type OtpFillInput = typeof OtpFillInput.Type;

export const OtpFillResult = Schema.Struct({
  filled: Schema.Boolean,
  source: Schema.NullOr(OtpSource),
  reason: Schema.Literals(["filled", "not-enabled", "no-code", "timeout", "stopped"]),
});
export type OtpFillResult = typeof OtpFillResult.Type;

/** A device that can open sealed sessions: its X25519 public key, registered with Keystone. */
export const DeviceKey = Schema.Struct({
  id: DeviceKeyId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  keystoneUser: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  publicKey: Base64Text,
  registeredAt: IsoDateTime,
  revokedAt: Schema.NullOr(IsoDateTime),
});
export type DeviceKey = typeof DeviceKey.Type;

/** @public */
export const SEALED_SESSION_ALGORITHM = "x25519-hkdf-sha256+aes-256-gcm";

/**
 * Ciphertext of a `SessionStatePlain`, sealed on the device that last held it. `wrappedKeys`
 * carries the content key wrapped to every device granted that client and site; Keystone adds
 * none and can open none. `aad` binds the ciphertext to its client, site and version.
 */
export const SealedSessionEnvelope = Schema.Struct({
  algorithm: Schema.Literal(SEALED_SESSION_ALGORITHM),
  client: ClientSlug,
  site: SiteHost,
  version: NonNegativeInt,
  nonce: Base64Text,
  ciphertext: Base64Text,
  ciphertextSha256: Sha256Hex,
  wrappedKeys: Schema.Array(
    Schema.Struct({
      deviceKeyId: DeviceKeyId,
      ephemeralPublicKey: Base64Text,
      wrappedKey: Base64Text,
    }),
  ).check(Schema.isMinLength(1)),
  sealedBy: DeviceKeyId,
  sealedAt: IsoDateTime,
});
export type SealedSessionEnvelope = typeof SealedSessionEnvelope.Type;

/** Metadata Keystone may list and audit. Never values. */
export const SessionVaultEntry = Schema.Struct({
  client: ClientSlug,
  site: SiteHost,
  version: NonNegativeInt,
  sizeBytes: NonNegativeInt,
  ciphertextSha256: Sha256Hex,
  updatedAt: IsoDateTime,
  updatedBy: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  lease: Schema.NullOr(
    Schema.Struct({
      leaseId: SessionLeaseId,
      holder: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
      machine: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
      expiresAt: IsoDateTime,
    }),
  ),
});
export type SessionVaultEntry = typeof SessionVaultEntry.Type;

/** @public */
export const SESSION_LEASE_MAX_MS = 4 * 3_600_000;
/** @public */
export const SESSION_LEASE_DEFAULT_MS = 30 * 60_000;

export const SessionCheckoutRequest = Schema.Struct({
  client: ClientSlug,
  site: SiteHost,
  deviceKeyId: DeviceKeyId,
  purpose: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  leaseMs: PositiveInt.check(Schema.isLessThanOrEqualTo(SESSION_LEASE_MAX_MS)),
});
export type SessionCheckoutRequest = typeof SessionCheckoutRequest.Type;

export const SessionLease = Schema.Struct({
  leaseId: SessionLeaseId,
  client: ClientSlug,
  site: SiteHost,
  baseVersion: NonNegativeInt,
  deviceKeyId: DeviceKeyId,
  grantedAt: IsoDateTime,
  expiresAt: IsoDateTime,
});
export type SessionLease = typeof SessionLease.Type;

export const SessionCheckoutResult = Schema.Union([
  Schema.TaggedStruct("CheckedOut", {
    lease: SessionLease,
    envelope: Schema.NullOr(SealedSessionEnvelope),
  }),
  Schema.TaggedStruct("Held", { holder: Schema.String, expiresAt: IsoDateTime }),
  Schema.TaggedStruct("NeedsApproval", {
    approvers: Schema.Array(Schema.String),
    requestId: Schema.String,
  }),
  Schema.TaggedStruct("Denied", { reason: Schema.String.check(Schema.isMaxLength(512)) }),
]);
export type SessionCheckoutResult = typeof SessionCheckoutResult.Type;

export const SessionCheckinRequest = Schema.Struct({
  leaseId: SessionLeaseId,
  baseVersion: NonNegativeInt,
  envelope: Schema.NullOr(SealedSessionEnvelope),
});
export type SessionCheckinRequest = typeof SessionCheckinRequest.Type;

export const SessionCheckinResult = Schema.Union([
  Schema.TaggedStruct("Stored", { version: NonNegativeInt }),
  Schema.TaggedStruct("Released", {}),
  Schema.TaggedStruct("LeaseExpired", {}),
  Schema.TaggedStruct("VersionConflict", { currentVersion: NonNegativeInt }),
]);
export type SessionCheckinResult = typeof SessionCheckinResult.Type;

export const SessionLeaseRenewRequest = Schema.Struct({
  leaseId: SessionLeaseId,
  leaseMs: PositiveInt.check(Schema.isLessThanOrEqualTo(SESSION_LEASE_MAX_MS)),
});
export type SessionLeaseRenewRequest = typeof SessionLeaseRenewRequest.Type;

/**
 * The opened session, in the desktop main process only (Playwright storage-state shape). It is
 * applied to a throwaway partition and re-sealed for check-in; it never crosses IPC, HTTP or a
 * model boundary in this form.
 */
export const SessionStatePlain = Schema.Struct({
  cookies: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      value: Schema.String,
      domain: Schema.String,
      path: Schema.String,
      expires: Schema.Finite,
      httpOnly: Schema.Boolean,
      secure: Schema.Boolean,
      sameSite: Schema.Literals(["Strict", "Lax", "None"]),
    }),
  ),
  origins: Schema.Array(
    Schema.Struct({
      origin: BrowserOrigin,
      localStorage: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
    }),
  ),
});
export type SessionStatePlain = typeof SessionStatePlain.Type;

/**
 * Keystone routes exposed for the session vault.
 * @public
 */
export const KEYSTONE_SESSION_VAULT_ROUTES = {
  registerDevice: "/v1/session-vault/devices",
  devices: "/v1/session-vault/devices",
  list: "/v1/session-vault/sessions",
  checkout: "/v1/session-vault/checkout",
  renew: "/v1/session-vault/renew",
  checkin: "/v1/session-vault/checkin",
} as const;

const JobId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
const JobTabId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const JobOrigin = Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(2_048));
const JobMarker = TrimmedNonEmptyString.check(Schema.isMaxLength(32));
const JobFingerprintKey = Schema.optional(Schema.String.check(Schema.isMaxLength(32)));

export const FormFillField = Schema.Struct({
  marker: JobMarker,
  value: Schema.String.check(Schema.isMaxLength(20_000)),
});
export type FormFillField = typeof FormFillField.Type;

export const ProvenanceChip = Schema.Struct({
  marker: JobMarker,
  label: Schema.String.check(Schema.isMaxLength(120)),
  source: Schema.Literals(["keystone", "flow", "vault", "prefs", "secret", "human"]),
  detail: Schema.String.check(Schema.isMaxLength(256)),
  updatedAt: Schema.NullOr(Schema.String),
});
export type ProvenanceChip = typeof ProvenanceChip.Type;

/**
 * A job the server's secret and file tools hand the desktop broker. A job may carry a value the
 * desktop types (an OTP code, a profile field); no result and no model-facing output ever does.
 */
export const SecretJob = Schema.Union([
  Schema.TaggedStruct("fill", {
    id: JobId,
    tabId: JobTabId,
    secretRef: Schema.String,
    fingerprintKey: JobFingerprintKey,
  }),
  Schema.TaggedStruct("fillLogin", {
    id: JobId,
    tabId: JobTabId,
    secretRef: Schema.String,
    fingerprintKey: JobFingerprintKey,
  }),
  Schema.TaggedStruct("totp", {
    id: JobId,
    tabId: JobTabId,
    origin: JobOrigin,
    fingerprintKey: JobFingerprintKey,
  }),
  Schema.TaggedStruct("otpCode", {
    id: JobId,
    tabId: JobTabId,
    origin: JobOrigin,
    code: Schema.String,
    fingerprintKey: JobFingerprintKey,
  }),
  Schema.TaggedStruct("secretState", { id: JobId, tabId: JobTabId }),
  Schema.TaggedStruct("refs", { id: JobId, origin: JobOrigin }),
  Schema.TaggedStruct("hasTotp", { id: JobId, origin: JobOrigin }),
  Schema.TaggedStruct("formRead", {
    id: JobId,
    tabId: JobTabId,
    selector: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  }),
  Schema.TaggedStruct("formFill", {
    id: JobId,
    tabId: JobTabId,
    origin: JobOrigin,
    fields: Schema.Array(FormFillField),
    chips: Schema.Array(ProvenanceChip),
  }),
  Schema.TaggedStruct("saveUrl", {
    id: JobId,
    tabId: JobTabId,
    url: Schema.String.check(Schema.isMaxLength(4_096)),
    client: Schema.NullOr(Schema.String),
    project: Schema.NullOr(Schema.String),
    kind: Schema.NullOr(Schema.String),
  }),
]);
export type SecretJob = typeof SecretJob.Type;

export const SecretJobResult = Schema.Struct({
  id: JobId,
  ok: Schema.Boolean,
  reason: Schema.String.check(Schema.isMaxLength(64)),
  data: Schema.optional(Schema.Unknown),
  detail: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Array(Schema.String)]),
    ),
  ),
});
export type SecretJobResult = typeof SecretJobResult.Type;

/** @public */
export const SECRETS_HTTP_PREFIX = "/api/slp-browser/secrets";
/** @public */
export const SECRET_JOB_ROUTES = {
  claim: `${SECRETS_HTTP_PREFIX}/jobs`,
  result: `${SECRETS_HTTP_PREFIX}/jobs/result`,
  locks: `${SECRETS_HTTP_PREFIX}/locks`,
  unlockBegin: `${SECRETS_HTTP_PREFIX}/locks/unlock/begin`,
  unlock: `${SECRETS_HTTP_PREFIX}/locks/unlock`,
} as const;

/** @public */
export const SecretTabLock = Schema.Struct({
  tabId: Schema.String,
  failures: Schema.Number,
  sinceMs: Schema.Number,
});
/** @public */
export type SecretTabLock = typeof SecretTabLock.Type;

/** @public */
export const SECRETS_AREA = defineArea({
  area: "secrets",
  methods: {
    listOtpSettings: { input: Schema.Void, output: Schema.Array(OtpSiteSettings) },
    updateOtpSettings: { input: OtpSiteSettings, output: Schema.Void },
    importTotp: {
      input: Schema.Struct({ format: Schema.Literals(["csv", "json"]), text: Schema.String }),
      output: Schema.Struct({ stored: NonNegativeInt }),
    },
    listVaultSessions: { input: Schema.Void, output: Schema.Array(SessionVaultEntry) },
    listTabLocks: { input: Schema.Void, output: Schema.Array(SecretTabLock) },
    unlockTab: { input: Schema.Struct({ tabId: Schema.String }), output: Schema.Void },
  },
  events: {
    leaseChanged: Schema.Struct({ client: ClientSlug, site: SiteHost }),
  },
});
