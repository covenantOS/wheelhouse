/**
 * Redaction for everything a model can read: exact secret values
 * a run used, card numbers that pass Luhn, SSNs, JWTs, bearer tokens and API key shapes, and the
 * values of password and one-time-code fields in page snapshots. Pure functions; the registry is
 * in memory only and never persisted.
 */

import { findFingerprintedRanges, parseFingerprint, type FingerprintKey } from "./fingerprint.ts";

export const REDACTED = "[redacted]";
export const REDACTED_TOO_DEEP = "[redacted: nested past the reading limit]";
export const REDACTED_TOO_LARGE = "[redacted: past the reading limit]";

const MIN_REGISTRY_VALUE_LENGTH = 4;
const STRADDLE_MARGIN = 128;
const MAX_ERROR_CHARS = 2_000;

export interface RedactLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxChars: number;
}

const DEFAULT_REDACT_LIMITS: RedactLimits = {
  maxDepth: 24,
  maxNodes: 20_000,
  maxChars: 2_000_000,
};

export interface SecretRegistry {
  readonly add: (value: string | null | undefined, ttlMs?: number) => void;
  readonly addFingerprints: (
    prints: ReadonlyArray<string>,
    key: FingerprintKey,
    ttlMs?: number,
  ) => void;
  readonly scrub: (text: string) => string;
  readonly size: () => number;
  readonly clear: () => void;
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const replaceRanges = (text: string, ranges: ReadonlyArray<readonly [number, number]>): string => {
  if (ranges.length === 0) return text;
  const sorted = ranges.toSorted((left, right) => left[0] - right[0] || right[1] - left[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  let out = "";
  let cursor = 0;
  for (const [start, end] of merged) {
    out += `${text.slice(cursor, start)}${REDACTED}`;
    cursor = end;
  }
  return out + text.slice(cursor);
};

/**
 * Remembers secret values used in a run so any echo of them is blanked. A value added with a TTL
 * (an OTP code) drops out of the set when it expires. Values the desktop holds arrive only as
 * keyed fingerprints of the value and its common encodings, so the server never keeps them.
 */
export const makeSecretRegistry = (now: () => number = Date.now): SecretRegistry => {
  const values = new Map<string, number>();
  const prints = new Map<
    string,
    {
      readonly key: FingerprintKey;
      expiresAt: number;
      readonly length: number;
      readonly hash: string;
    }
  >();
  let pattern: RegExp | null = null;
  const expiryFor = (ttlMs: number | undefined) =>
    ttlMs === undefined ? Number.POSITIVE_INFINITY : now() + ttlMs;
  const prune = () => {
    const at = now();
    for (const [value, expiresAt] of values) {
      if (expiresAt <= at) {
        values.delete(value);
        pattern = null;
      }
    }
    for (const [id, entry] of prints) if (entry.expiresAt <= at) prints.delete(id);
  };
  const printGroups = () => {
    const groups = new Map<FingerprintKey, Map<number, Set<string>>>();
    for (const entry of prints.values()) {
      const byLength = groups.get(entry.key) ?? new Map<number, Set<string>>();
      groups.set(entry.key, byLength);
      const set = byLength.get(entry.length) ?? new Set<string>();
      byLength.set(entry.length, set);
      set.add(entry.hash);
    }
    return groups;
  };
  return {
    add: (value, ttlMs) => {
      if (typeof value !== "string" || value.length < MIN_REGISTRY_VALUE_LENGTH) return;
      const expiresAt = expiryFor(ttlMs);
      if (!values.has(value)) pattern = null;
      values.set(value, Math.max(values.get(value) ?? 0, expiresAt));
    },
    addFingerprints: (list, key, ttlMs) => {
      const expiresAt = expiryFor(ttlMs);
      for (const print of list) {
        const parsed = parseFingerprint(print);
        if (parsed === null) continue;
        const hash = `${parsed.h1}:${parsed.h2}`;
        const id = `${key.a}.${key.b}/${parsed.length}/${hash}`;
        const existing = prints.get(id);
        if (existing !== undefined) existing.expiresAt = Math.max(existing.expiresAt, expiresAt);
        else prints.set(id, { key, expiresAt, length: parsed.length, hash });
      }
    },
    scrub: (text) => {
      prune();
      let out = text;
      if (values.size > 0) {
        pattern ??= new RegExp(
          [...values.keys()]
            .toSorted((a, b) => b.length - a.length)
            .map(escapeRegExp)
            .join("|"),
          "g",
        );
        out = out.replace(pattern, REDACTED);
      }
      if (prints.size === 0) return out;
      for (const [key, byLength] of printGroups()) {
        out = replaceRanges(out, findFingerprintedRanges(out, byLength, key));
      }
      return out;
    },
    size: () => {
      prune();
      return values.size + prints.size;
    },
    clear: () => {
      values.clear();
      prints.clear();
      pattern = null;
    },
  };
};

/** The process-wide registry: every secret value a fill, OTP or form run touched. */
export const sharedSecretRegistry: SecretRegistry = makeSecretRegistry();

export const luhnValid = (digits: string): boolean => {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
};

const CARD_PREFIXES: ReadonlyArray<{
  readonly test: RegExp;
  readonly lengths: ReadonlyArray<number>;
}> = [
  { test: /^4/, lengths: [13, 16, 19] },
  { test: /^(5[1-5]|2(2[2-9][1-9]|2[3-9]|[3-6]|7[01]|720))/, lengths: [16] },
  { test: /^3[47]/, lengths: [15] },
  { test: /^(6011|65|64[4-9])/, lengths: [16, 19] },
  { test: /^35/, lengths: [16, 19] },
  { test: /^3(0[0-5]|[68])/, lengths: [14, 16, 19] },
  { test: /^62/, lengths: [16, 17, 18, 19] },
];

/** A run of digits that is a plausible payment card: known brand prefix, right length, Luhn. */
export const looksLikeCardNumber = (digits: string): boolean =>
  CARD_PREFIXES.some((brand) => brand.test.test(digits) && brand.lengths.includes(digits.length)) &&
  luhnValid(digits);

const CARD_CANDIDATE = /\b\d(?:[ -]?\d){12,18}\b/g;
const SSN_DASHED = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
const SSN_LABELLED = /\b(ssn|social security(?: number)?)(\W{0,20})(\d{9})\b/gi;
const JWT = /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{6,}\b/g;
const BEARER = /\b(bearer)\s+[A-Za-z0-9._~+/=-]{16,}/gi;
const KEY_SHAPES: ReadonlyArray<RegExp> = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b[sr]k_live_[A-Za-z0-9]{16,}\b/g,
  /\bghp_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
];
const LABELLED_SECRET =
  /\b(api[_ -]?key|secret|access[_ -]?token|refresh[_ -]?token|auth[_ -]?token|password|passwd)(\s*[:=]\s*)["']?([A-Za-z0-9._~+/=-]{8,})["']?/gi;

const redactShapes = (text: string, registry: SecretRegistry | undefined): string => {
  let out = registry === undefined ? text : registry.scrub(text);
  out = out.replace(JWT, REDACTED);
  out = out.replace(BEARER, (_match, word: string) => `${word} ${REDACTED}`);
  for (const shape of KEY_SHAPES) out = out.replace(shape, REDACTED);
  out = out.replace(
    LABELLED_SECRET,
    (_match, label: string, separator: string) => `${label}${separator}${REDACTED}`,
  );
  out = out.replace(SSN_DASHED, REDACTED);
  out = out.replace(
    SSN_LABELLED,
    (_match, label: string, gap: string) => `${label}${gap}${REDACTED}`,
  );
  out = out.replace(CARD_CANDIDATE, (match) => {
    const digits = match.replace(/[ -]/g, "");
    return looksLikeCardNumber(digits) ? `[card ending ${digits.slice(-4)}]` : match;
  });
  return out;
};

/**
 * Redacts every sensitive shape in a string. The registry, when given, scrubs exact values and
 * fingerprints first. Text past `maxChars` is cut before it is examined, minus a margin so a
 * value straddling the cut never leaves half of itself behind.
 */
export const redactSensitiveText = (
  text: string,
  registry?: SecretRegistry,
  limits: Pick<RedactLimits, "maxChars"> = DEFAULT_REDACT_LIMITS,
): string => {
  if (text.length <= limits.maxChars) return redactShapes(text, registry);
  const kept = text.slice(0, Math.max(0, limits.maxChars - STRADDLE_MARGIN));
  return `${redactShapes(kept, registry)}${REDACTED_TOO_LARGE}`;
};

/** An error's text for a model: the same rules, and never longer than a short paragraph. */
export const redactErrorMessage = (message: string, registry?: SecretRegistry): string =>
  redactSensitiveText(message, registry, { maxChars: MAX_ERROR_CHARS });

const SENSITIVE_KEY =
  /^(password|passwd|pwd|passcode|secret|client_?secret|token|access_?token|refresh_?token|id_?token|api_?key|authorization|cookie|set-cookie|otp|totp|one_?time_?(code|password)|verification_?code|mfa_?code|ssn|card_?number|cvv|cvc|security_?code|pin)$/i;

interface Budget {
  nodes: number;
  chars: number;
}

interface Walk {
  readonly registry: SecretRegistry | undefined;
  readonly rule: (text: string) => string;
  readonly limits: RedactLimits;
  readonly budget: Budget;
  readonly blankField: (record: Record<string, unknown>, key: string, entry: unknown) => boolean;
}

const walkString = (walk: Walk, text: string): string => {
  if (text.length > walk.budget.chars) {
    const kept = text.slice(0, Math.max(0, walk.budget.chars - STRADDLE_MARGIN));
    walk.budget.chars = 0;
    return `${walk.rule(kept)}${REDACTED_TOO_LARGE}`;
  }
  walk.budget.chars -= text.length;
  return walk.rule(text);
};

const walkValue = (walk: Walk, value: unknown, depth: number): unknown => {
  walk.budget.nodes -= 1;
  if (walk.budget.nodes < 0 || walk.budget.chars <= 0) return REDACTED_TOO_LARGE;
  if (depth > walk.limits.maxDepth) return REDACTED_TOO_DEEP;
  if (typeof value === "string") return walkString(walk, value);
  if (typeof value === "number" || typeof value === "bigint") {
    const text = String(value);
    return walk.rule(text) === text ? value : REDACTED;
  }
  if (value === null || typeof value === "boolean" || value === undefined) return value;
  if (Array.isArray(value)) return value.map((entry) => walkValue(walk, entry, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    let hidden = 0;
    const record = value as Record<string, unknown>;
    for (const [key, entry] of Object.entries(record)) {
      const cleanKey = walkString(walk, key);
      const outKey = cleanKey === key ? key : `${REDACTED} ${(hidden += 1)}`;
      out[outKey] =
        SENSITIVE_KEY.test(key) && entry !== null && entry !== undefined && entry !== ""
          ? REDACTED
          : walk.blankField(record, key, entry)
            ? REDACTED
            : walkValue(walk, entry, depth + 1);
    }
    return out;
  }
  return REDACTED;
};

const freshBudget = (limits: RedactLimits): Budget => ({
  nodes: limits.maxNodes,
  chars: limits.maxChars,
});

/**
 * Walks any JSON value: sensitive keys lose their value whatever its shape, keys and strings go
 * through the text rules, numbers that are a registered secret are blanked, and anything past
 * the depth or size limits is withheld rather than returned unexamined.
 */
export const redactSensitiveJson = <T>(
  value: T,
  registry?: SecretRegistry,
  limits: RedactLimits = DEFAULT_REDACT_LIMITS,
): T =>
  walkValue(
    {
      registry,
      rule: (text) => redactShapes(text, registry),
      limits,
      budget: freshBudget(limits),
      blankField: () => false,
    },
    value,
    0,
  ) as T;

/**
 * Only the registry's rule (exact values and fingerprints), with the same fail-closed limits:
 * what the page-operation seam applies to every tool's reads, built-in preview tools included.
 */
export const scrubRegisteredJson = <T>(
  value: T,
  registry: SecretRegistry,
  limits: RedactLimits = DEFAULT_REDACT_LIMITS,
): T =>
  walkValue(
    {
      registry,
      rule: (text) => registry.scrub(text),
      limits,
      budget: freshBudget(limits),
      blankField: () => false,
    },
    value,
    0,
  ) as T;

const SECRET_FIELD_NAME =
  /(password|passcode|one[- ]?time|verification code|security code|otp|2fa|two[- ]factor|cvv|cvc|card number|credit card|social security|ssn|routing number|account number)/i;

const isSecretFieldNode = (node: Record<string, unknown>): boolean => {
  const type = String(node["type"] ?? node["inputType"] ?? "").toLowerCase();
  if (type === "password") return true;
  const autocomplete = String(node["autocomplete"] ?? "").toLowerCase();
  if (/one-time-code|cc-number|cc-csc|cc-exp|current-password|new-password/.test(autocomplete)) {
    return true;
  }
  const role = String(node["role"] ?? "").toLowerCase();
  const label = [node["name"], node["label"], node["placeholder"], node["id"]]
    .filter((part): part is string => typeof part === "string")
    .join(" ");
  return (
    (role === "textbox" || role === "" || role === "spinbutton") && SECRET_FIELD_NAME.test(label)
  );
};

/**
 * What a model may read of a page snapshot: password, one-time-code, card and similar fields keep
 * their shape and lose their value, every string is scrubbed of card numbers, SSNs, tokens and
 * the registry's values, and what lies past the limits is withheld.
 */
export const redactPageSnapshot = <T>(
  snapshot: T,
  registry?: SecretRegistry,
  limits: RedactLimits = DEFAULT_REDACT_LIMITS,
): T =>
  walkValue(
    {
      registry,
      rule: (text) => redactShapes(text, registry),
      limits,
      budget: freshBudget(limits),
      blankField: (record, key, entry) =>
        (key === "value" || key === "text" || key === "defaultValue") &&
        typeof entry === "string" &&
        entry !== "" &&
        isSecretFieldNode(record),
    },
    snapshot,
    0,
  ) as T;
