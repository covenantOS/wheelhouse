/**
 * Secret redaction for captured request/response bodies. Runs
 * before anything is stored or crosses the desktop→server link. Keys that name secrets and
 * token-shaped values become `[secret]` placeholders of the same JSON type so schema inference
 * still sees the field.
 */

export const SECRET_KEY =
  /passw|passwd|secret|token|api[-_]?key|apikey|authoriz|credential|private[-_]?key|session|cookie|csrf|xsrf|card[-_]?number|cvv|cvc|ssn|otp|one[-_]?time|bearer|jwt|signat|access[-_]?key|refresh|client[-_]?secret|encrypt|salt|vault|pin\b/i;

const TOKEN_VALUE = /^eyJ[A-Za-z0-9_-]{8,}/; // JWTs
const OPAQUE_TOKEN = /^[A-Za-z0-9_+\-/=]{48,}$/; // long opaque secrets; ids stay under 48
const EMAILISH = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MAX_STRING = 2_048;
const MAX_DEPTH = 8;
const MAX_KEYS = 128;
const MAX_ITEMS = 64;

const redacted = (value: unknown): unknown =>
  typeof value === "number" ? 0 : typeof value === "boolean" ? false : "[secret]";

const walk = (value: unknown, depth: number, insideSecret: boolean): unknown => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "boolean") {
    return insideSecret ? redacted(value) : value;
  }
  if (typeof value === "string") {
    if (insideSecret || TOKEN_VALUE.test(value) || OPAQUE_TOKEN.test(value)) return "[secret]";
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }
  if (depth >= MAX_DEPTH) return "[deep]";
  if (Array.isArray(value))
    return value.slice(0, MAX_ITEMS).map((item) => walk(item, depth + 1, insideSecret));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (count++ >= MAX_KEYS) break;
      const secret = insideSecret || SECRET_KEY.test(key);
      out[key] = walk(child, depth + 1, secret);
    }
    return out;
  }
  return null;
};

/** Deep-copies a JSON value with secrets replaced and sizes capped. */
export const redactJson = (value: unknown): unknown => walk(value, 0, false);

/**
 * For tests and store audits: under a secret-named key only placeholders may survive;
 * elsewhere no string may look like a token or e-mail. Key names themselves stay — schemas
 * need them.
 */
export const isFullyRedacted = (value: unknown, depth = 0, underSecret = false): boolean => {
  if (value === null || typeof value === "number" || typeof value === "boolean") return true;
  if (typeof value === "string") {
    if (underSecret) return value === "[secret]" || value === "[deep]";
    return !TOKEN_VALUE.test(value) && !OPAQUE_TOKEN.test(value) && !EMAILISH.test(value);
  }
  if (depth > MAX_DEPTH + 2) return false;
  if (Array.isArray(value))
    return value.every((item) => isFullyRedacted(item, depth + 1, underSecret));
  if (typeof value === "object")
    return Object.entries(value as Record<string, unknown>).every(([key, child]) =>
      isFullyRedacted(child, depth + 1, underSecret || SECRET_KEY.test(key)),
    );
  return false;
};
