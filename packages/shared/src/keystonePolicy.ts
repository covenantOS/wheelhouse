import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const encoder = new TextEncoder();

export interface ParsedPolicyTarget {
  readonly ok: true;
  readonly scheme: "https:" | "http:";
  readonly host: string;
  readonly port: string;
  readonly origin: string;
  readonly isIpLiteral: boolean;
  readonly isLoopback: boolean;
  readonly isLinkLocal: boolean;
  readonly isPrivateOrReserved: boolean;
  readonly isLocalDomain: boolean;
  readonly requiresExplicitPolicy: boolean;
  readonly classificationReason: string | null;
}

export interface InvalidPolicyTarget {
  readonly ok: false;
  readonly reason: string;
}

export type PolicyTargetParseResult = ParsedPolicyTarget | InvalidPolicyTarget;

export type ParsedPolicyRulePattern =
  | { readonly kind: "any" }
  | {
      readonly kind: "exact" | "wildcard";
      readonly scheme: "https:" | "http:";
      readonly host: string;
      readonly port: string;
    };

export const SENSITIVE_KEY_PATTERN =
  /pass(word|phrase|code)?|secret|token|auth(orization)?|cookie|session|credential|api[-_]?key|bearer|ssn|social|cvv|cvc|card|account[-_]?number|routing|pin|otp|totp|mfa|signature|private|email|phone/i;

const LABELED_CODE_PATTERN =
  /\b(?:otp|code|passcode|pin|totp|mfa|verification)\s*[:=#-]?\s*\d{4,8}\b/gi;
const STANDALONE_OTP_PATTERN = /(?<![0-9a-fA-F-])\d{6}(?![0-9a-fA-F-])/g;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_SECRET_PARAM_PATTERN =
  /([?&](?:token|secret|password|passcode|code|api_key|apikey|auth|session|access_token|refresh_token)=)[^&#\s]+/gi;
const KV_SECRET_PATTERN =
  /((?:token|secret|password|passcode|api_key|apikey|authorization)\s*[:=]\s*)[^\s,;'"`]+/gi;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD_PATTERN = /\b(?:\d[ -]*?){13,19}\b/g;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const HTTP_SCHEME_PREFIX = /^https?:\/\//i;
const DNS_LABEL_STRIP = /\.+$/;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const isValidIpv4Tuple = (a: number, b: number, c: number, d: number): boolean =>
  a >= 0 && a <= 255 && b >= 0 && b <= 255 && c >= 0 && c <= 255 && d >= 0 && d <= 255;

const classifyIpv4 = (
  a: number,
  b: number,
  c: number,
  d: number,
): {
  readonly isLoopback: boolean;
  readonly isLinkLocal: boolean;
  readonly isPrivateOrReserved: boolean;
  readonly reason: string | null;
} => {
  if (!isValidIpv4Tuple(a, b, c, d)) {
    return {
      isLoopback: false,
      isLinkLocal: false,
      isPrivateOrReserved: true,
      reason: "invalid IPv4 literal",
    };
  }
  if (a === 127 || a === 0) {
    return {
      isLoopback: true,
      isLinkLocal: false,
      isPrivateOrReserved: true,
      reason: "loopback IPv4 address",
    };
  }
  if (a === 169 && b === 254) {
    return {
      isLoopback: false,
      isLinkLocal: true,
      isPrivateOrReserved: true,
      reason: "link-local IPv4 address",
    };
  }
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return {
      isLoopback: false,
      isLinkLocal: false,
      isPrivateOrReserved: true,
      reason: "private RFC1918 IPv4 address",
    };
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return {
      isLoopback: false,
      isLinkLocal: false,
      isPrivateOrReserved: true,
      reason: "shared CGNAT IPv4 address",
    };
  }
  if (
    a >= 224 ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 0 && (c === 0 || c === 2))
  ) {
    return {
      isLoopback: false,
      isLinkLocal: false,
      isPrivateOrReserved: true,
      reason: "reserved IPv4 address",
    };
  }
  return {
    isLoopback: false,
    isLinkLocal: false,
    isPrivateOrReserved: false,
    reason: null,
  };
};

const parseIpv6Groups = (inner: string): ReadonlyArray<number> | null => {
  const pctIndex = inner.indexOf("%");
  const clean = pctIndex === -1 ? inner : inner.slice(0, pctIndex);
  if (clean.length === 0) return null;
  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const parseSegment = (segment: string): ReadonlyArray<number> | null => {
    if (segment === "") return [];
    const parts = segment.split(":");
    const groups: number[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i] ?? "";
      if (part.includes(".")) {
        if (i !== parts.length - 1) return null;
        const ipv4 = IPV4_PATTERN.exec(part);
        if (!ipv4) return null;
        const a = Number(ipv4[1]);
        const b = Number(ipv4[2]);
        const c = Number(ipv4[3]);
        const d = Number(ipv4[4]);
        if (!isValidIpv4Tuple(a, b, c, d)) return null;
        groups.push((a << 8) | b, (c << 8) | d);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
        groups.push(Number.parseInt(part, 16));
      }
    }
    return groups;
  };

  if (halves.length === 1) {
    const groups = parseSegment(halves[0] ?? "");
    return groups !== null && groups.length === 8 ? groups : null;
  }

  const head = parseSegment(halves[0] ?? "");
  const tail = parseSegment(halves[1] ?? "");
  if (head === null || tail === null || head.length + tail.length > 7) return null;
  const zeros = Array.from({ length: 8 - head.length - tail.length }, () => 0);
  return [...head, ...zeros, ...tail];
};

const classifyIpv6 = (
  inner: string,
): {
  readonly isLoopback: boolean;
  readonly isLinkLocal: boolean;
  readonly isPrivateOrReserved: boolean;
  readonly reason: string | null;
} => {
  const groups = parseIpv6Groups(inner);
  if (groups === null) {
    return {
      isLoopback: false,
      isLinkLocal: false,
      isPrivateOrReserved: true,
      reason: "invalid IPv6 literal",
    };
  }
  const first7Zero = groups.slice(0, 7).every((g) => g === 0);
  if (first7Zero && (groups[7] === 1 || groups[7] === 0)) {
    return {
      isLoopback: true,
      isLinkLocal: false,
      isPrivateOrReserved: true,
      reason: "loopback or unspecified IPv6 address",
    };
  }
  if ((groups[0]! & 0xffc0) === 0xfe80) {
    return {
      isLoopback: false,
      isLinkLocal: true,
      isPrivateOrReserved: true,
      reason: "link-local IPv6 address",
    };
  }
  if ((groups[0]! & 0xfe00) === 0xfc00 || (groups[0]! & 0xff00) === 0xff00) {
    return {
      isLoopback: false,
      isLinkLocal: false,
      isPrivateOrReserved: true,
      reason: "private or multicast IPv6 address",
    };
  }
  // Handle ::ffff:0:0/96 IPv4-mapped IPv6 and ::/96 IPv4-compatible addresses.
  const first5Zero = groups.slice(0, 5).every((g) => g === 0);
  if (first5Zero && (groups[5] === 0xffff || groups[5] === 0)) {
    const hi = groups[6]!;
    const lo = groups[7]!;
    const a = (hi >> 8) & 0xff;
    const b = hi & 0xff;
    const c = (lo >> 8) & 0xff;
    const d = lo & 0xff;
    return classifyIpv4(a, b, c, d);
  }
  return {
    isLoopback: false,
    isLinkLocal: false,
    isPrivateOrReserved: false,
    reason: null,
  };
};

const canonicalizePolicyHost = (rawHostname: string): string => {
  const trimmed = rawHostname.trim().toLowerCase();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed) || /\s/.test(trimmed)) return "";
  const noTrailingDots = trimmed.replace(DNS_LABEL_STRIP, "");
  if (noTrailingDots.length === 0 || noTrailingDots.includes("..")) return "";
  if (noTrailingDots.startsWith("[") && noTrailingDots.endsWith("]")) {
    return noTrailingDots;
  }
  // Ensure punycode canonicalization even after stripping trailing dots.
  try {
    const reparsed = new URL(`https://${noTrailingDots}`);
    const canonical = reparsed.hostname.toLowerCase().replace(DNS_LABEL_STRIP, "");
    if (canonical.length === 0 || canonical.includes("..")) return "";
    return canonical;
  } catch {
    return "";
  }
};

export const parsePolicyTargetUrl = (rawUrl: string): PolicyTargetParseResult => {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return { ok: false, reason: "Empty or malformed URL." };
  }
  if (!HTTP_SCHEME_PREFIX.test(trimmed)) {
    return { ok: false, reason: "Only http: and https: URLs are allowed." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Malformed URL rejected fail-closed." };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: `Unsupported URL scheme: ${parsed.protocol}` };
  }

  const host = canonicalizePolicyHost(parsed.hostname);
  if (host.length === 0) {
    return { ok: false, reason: "URL has no valid canonical host." };
  }

  const scheme = parsed.protocol;
  const port = parsed.port !== "" ? parsed.port : scheme === "https:" ? "443" : "80";
  const isDefaultPort =
    (scheme === "https:" && port === "443") || (scheme === "http:" && port === "80");
  const origin = `${scheme}//${host}${isDefaultPort ? "" : `:${port}`}`;

  const ipv4Match = IPV4_PATTERN.exec(host);
  if (ipv4Match) {
    const info = classifyIpv4(
      Number(ipv4Match[1]),
      Number(ipv4Match[2]),
      Number(ipv4Match[3]),
      Number(ipv4Match[4]),
    );
    return {
      ok: true,
      scheme,
      host,
      port,
      origin,
      isIpLiteral: true,
      isLoopback: info.isLoopback,
      isLinkLocal: info.isLinkLocal,
      isPrivateOrReserved: info.isPrivateOrReserved,
      isLocalDomain: false,
      requiresExplicitPolicy: true,
      classificationReason: info.reason ?? "raw IPv4 literal",
    };
  }

  if (host.startsWith("[") && host.endsWith("]")) {
    const info = classifyIpv6(host.slice(1, -1));
    return {
      ok: true,
      scheme,
      host,
      port,
      origin,
      isIpLiteral: true,
      isLoopback: info.isLoopback,
      isLinkLocal: info.isLinkLocal,
      isPrivateOrReserved: info.isPrivateOrReserved,
      isLocalDomain: false,
      requiresExplicitPolicy: true,
      classificationReason: info.reason ?? "raw IPv6 literal",
    };
  }

  const isLocalDomain =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "local" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    !host.includes(".");

  return {
    ok: true,
    scheme,
    host,
    port,
    origin,
    isIpLiteral: false,
    isLoopback: host === "localhost" || host.endsWith(".localhost"),
    isLinkLocal: false,
    isPrivateOrReserved: false,
    isLocalDomain,
    requiresExplicitPolicy: isLocalDomain,
    classificationReason: isLocalDomain ? "local or internal hostname" : null,
  };
};

export const parsePolicyRulePattern = (pattern: string): ParsedPolicyRulePattern | null => {
  const trimmed = pattern.trim().toLowerCase();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed) || /\s/.test(trimmed)) {
    return null;
  }
  if (trimmed === "*") return { kind: "any" };
  if (trimmed.includes("@") || trimmed.includes("?") || trimmed.includes("#")) return null;

  let hasScheme = HTTP_SCHEME_PREFIX.test(trimmed);
  let working = trimmed;
  if (!hasScheme && /^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !trimmed.includes("[")) {
    // Reject non-http schemes like file:, javascript:, chrome-extension: in rule patterns.
    return null;
  }
  if (!hasScheme) {
    working = `https://${working}`;
    hasScheme = true;
  }

  const schemeMatch = /^(https?:\/\/)(.+)$/i.exec(working);
  if (!schemeMatch) return null;
  const schemePrefix = schemeMatch[1]!.toLowerCase();
  const rest = schemeMatch[2]!;

  let wildcard = false;
  let hostAndPort = rest;
  if (hostAndPort.startsWith("*.")) {
    wildcard = true;
    hostAndPort = hostAndPort.slice(2);
  }
  if (hostAndPort.includes("*")) return null;
  // Disallow non-empty paths on origin patterns (trailing slash only).
  const slashIdx = hostAndPort.indexOf("/");
  if (slashIdx !== -1 && hostAndPort.slice(slashIdx) !== "/") {
    return null;
  }

  const target = parsePolicyTargetUrl(`${schemePrefix}${hostAndPort}`);
  if (!target.ok) return null;
  if (wildcard && target.isIpLiteral) return null;

  return {
    kind: wildcard ? "wildcard" : "exact",
    scheme: target.scheme,
    host: target.host,
    port: target.port,
  };
};

export const matchesPolicyRulePattern = (
  target: ParsedPolicyTarget,
  rulePattern: string,
): boolean => {
  const parsed = parsePolicyRulePattern(rulePattern);
  if (parsed === null) return false;
  if (parsed.kind === "any") {
    return !target.requiresExplicitPolicy;
  }
  if (target.scheme !== parsed.scheme || target.port !== parsed.port) {
    return false;
  }
  if (parsed.kind === "exact") {
    return target.host === parsed.host;
  }
  if (target.isIpLiteral) return false;
  return target.host !== parsed.host && target.host.endsWith(`.${parsed.host}`);
};

export const isOriginHardBlockedHost = (
  canonicalHost: string,
  hardBlockedDomains: ReadonlyArray<string>,
): boolean => {
  if (canonicalHost.length === 0) return false;
  for (const domain of hardBlockedDomains) {
    const normalized = canonicalizePolicyHost(domain);
    if (normalized.length === 0) continue;
    if (canonicalHost === normalized || canonicalHost.endsWith(`.${normalized}`)) {
      return true;
    }
  }
  return false;
};

export const sanitizeUrlStrict = (rawUrl: string): string | null => {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) return null;
  if (!HTTP_SCHEME_PREFIX.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = canonicalizePolicyHost(parsed.hostname);
  if (host.length === 0) return null;
  const port = parsed.port !== "" ? parsed.port : parsed.protocol === "https:" ? "443" : "80";
  const isDefaultPort =
    (parsed.protocol === "https:" && port === "443") ||
    (parsed.protocol === "http:" && port === "80");
  const origin = `${parsed.protocol}//${host}${isDefaultPort ? "" : `:${port}`}`;
  const queryKeys = [...new Set(parsed.searchParams.keys())].sort();
  const query =
    queryKeys.length > 0
      ? `?${queryKeys.map((key) => `${encodeURIComponent(key)}=`).join("&")}`
      : "";
  return `${origin}${parsed.pathname}${query}`;
};

export const redactString = (raw: string): string =>
  raw
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(URL_SECRET_PARAM_PATTERN, "$1[REDACTED]")
    .replace(KV_SECRET_PATTERN, "$1[REDACTED]")
    .replace(LABELED_CODE_PATTERN, "[REDACTED_OTP]")
    .replace(STANDALONE_OTP_PATTERN, "[REDACTED_OTP]")
    .replace(SSN_PATTERN, "[REDACTED_SSN]")
    .replace(CARD_PATTERN, (match) => {
      const digits = match.replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 ? "[REDACTED_PAN]" : match;
    });

const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
};

const sha256Hex = (input: string): string => bytesToHex(sha256(encoder.encode(input)));

export const computeOperationHash = (input: {
  readonly origin: string;
  readonly action: string;
  readonly target: string;
  readonly payload?: unknown;
}): string =>
  sha256Hex(
    canonicalJson({
      origin: input.origin,
      action: input.action,
      target: input.target,
      ...(input.payload === undefined ? {} : { payload: input.payload }),
    }),
  );

export const deriveApprovalGrantId = (token: string): string =>
  `grant_${sha256Hex(`wheelhouse:grant:${token}`).slice(0, 24)}`;

export const computePolicyRevision = (input: {
  readonly killSwitch: {
    readonly globalRevoked: boolean;
    readonly revokedSessions: ReadonlyArray<string>;
  };
  readonly rules: ReadonlyArray<{
    readonly id: string;
    readonly originPattern: string;
    readonly action: string;
    readonly mode: string;
    readonly updatedAt?: string | undefined;
  }>;
}): string =>
  `pol_${sha256Hex(
    canonicalJson({
      globalRevoked: input.killSwitch.globalRevoked,
      revokedSessions: [...input.killSwitch.revokedSessions].sort(),
      rules: input.rules
        .map((rule) => ({
          id: rule.id,
          originPattern: rule.originPattern,
          action: rule.action,
          mode: rule.mode,
          updatedAt: rule.updatedAt ?? "",
        }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    }),
  ).slice(0, 16)}`;

const SAFE_RECEIPT_ARG_KEYS: ReadonlySet<string> = new Set([
  "target",
  "origin",
  "scriptName",
  "stepCount",
  "steps",
  "stepsCompleted",
  "fallbackStep",
  "healedCount",
  "paramKeys",
  "tabId",
  "sessionId",
  "recordingId",
  "networkShapes",
  "scrubbedCount",
  "uploaded",
  "approvalId",
  "policyRevision",
  "operationHash",
  "consumedGrantId",
  "stepIndex",
  "op",
  "page",
]);

const RECEIPT_NUMBER_KEYS: ReadonlySet<string> = new Set([
  "stepCount",
  "steps",
  "stepsCompleted",
  "fallbackStep",
  "healedCount",
  "networkShapes",
  "scrubbedCount",
  "stepIndex",
  "page",
]);

const RECEIPT_BOOLEAN_KEYS: ReadonlySet<string> = new Set(["uploaded"]);

const RECEIPT_IDENTIFIER_PATTERN = /^[A-Za-z0-9_.:/#-]{1,80}$/;
const RECEIPT_PARAM_KEY_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const RECEIPT_SECRET_TOKEN_PATTERN =
  /(\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b|\bBasic\s+[A-Za-z0-9+/=]{8,}\b|\bkb_[A-Za-z0-9]{16,}\b|\b(?:sk_live|sk_test|pk_live|ghp|gho|xoxb|xoxp)_[A-Za-z0-9_-]{8,}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b|otpauth:\/\/\S+)/i;

export const projectSafeReceiptArgs = (
  args: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!SAFE_RECEIPT_ARG_KEYS.has(key)) continue;
    if (key === "origin") {
      if (typeof value !== "string") continue;
      const parsed = parsePolicyTargetUrl(value);
      if (parsed.ok) {
        out.origin = parsed.origin;
      } else {
        const cleaned = sanitizeUrlStrict(value);
        if (cleaned !== null) out.origin = cleaned;
      }
      continue;
    }
    if (key === "paramKeys") {
      if (!Array.isArray(value)) continue;
      const safeKeys: string[] = [];
      for (const entry of value.slice(0, 50)) {
        if (
          typeof entry === "string" &&
          RECEIPT_PARAM_KEY_PATTERN.test(entry) &&
          !SENSITIVE_KEY_PATTERN.test(entry)
        ) {
          safeKeys.push(entry);
        }
      }
      out.paramKeys = safeKeys;
      continue;
    }
    if (RECEIPT_NUMBER_KEYS.has(key)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        out[key] = value;
      }
      continue;
    }
    if (RECEIPT_BOOLEAN_KEYS.has(key)) {
      if (typeof value === "boolean") {
        out[key] = value;
      }
      continue;
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (
        trimmed.length > 0 &&
        !CONTROL_CHAR_PATTERN.test(trimmed) &&
        RECEIPT_IDENTIFIER_PATTERN.test(trimmed) &&
        !RECEIPT_SECRET_TOKEN_PATTERN.test(trimmed) &&
        redactString(trimmed) === trimmed
      ) {
        out[key] = trimmed;
      }
    }
  }
  return out;
};

const SAFE_TAG_PATTERN = /^[a-z][a-z0-9-]{0,30}$/;
const SAFE_ROLE_PATTERN = /^[a-z][a-z0-9_-]{0,30}$/;
const SAFE_ID_SELECTOR_PATTERN = /^(?:([a-z][a-z0-9-]{0,30}))?#([a-zA-Z][a-zA-Z0-9_-]{0,63})$/;
const SAFE_ATTR_SELECTOR_PATTERN =
  /^([a-z][a-z0-9-]{0,30})?\[(role|data-testid|data-test|name|type)="([a-zA-Z0-9_.:/-]{1,64})"\]$/;
const SAFE_CLASS_SELECTOR_PATTERN =
  /^([a-z][a-z0-9-]{0,30})(?:\.[a-zA-Z][a-zA-Z0-9_-]{0,40}){1,2}$/;

const containsUnsafeSelectorValue = (value: string): boolean =>
  CONTROL_CHAR_PATTERN.test(value) ||
  RECEIPT_SECRET_TOKEN_PATTERN.test(value) ||
  /javascript:|<script/i.test(value) ||
  /\d{6,}/.test(value) ||
  /[0-9a-f]{24,}/i.test(value) ||
  /(?=.*[A-Z])(?=.*[a-z])(?=.*\d)[A-Za-z0-9+/=]{20,}/.test(value) ||
  redactString(value) !== value;

export const sanitizeTeachSelector = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 100 || /\s/.test(trimmed)) return null;
  if (containsUnsafeSelectorValue(trimmed)) return null;

  const lower = trimmed.toLowerCase();
  if (SAFE_TAG_PATTERN.test(lower) && trimmed === lower) {
    return lower;
  }

  const idMatch = SAFE_ID_SELECTOR_PATTERN.exec(trimmed);
  if (idMatch !== null) {
    const tag = idMatch[1]?.toLowerCase() ?? "";
    const id = idMatch[2]!;
    if (containsUnsafeSelectorValue(id)) return null;
    return `${tag}#${id}`;
  }

  const attrMatch = SAFE_ATTR_SELECTOR_PATTERN.exec(trimmed);
  if (attrMatch !== null) {
    const tag = attrMatch[1]?.toLowerCase() ?? "";
    const attrName = attrMatch[2]!;
    const attrValue = attrMatch[3]!;
    if (containsUnsafeSelectorValue(attrValue)) return null;
    return `${tag}[${attrName}="${attrValue}"]`;
  }

  const classMatch = SAFE_CLASS_SELECTOR_PATTERN.exec(trimmed);
  if (classMatch !== null) {
    return trimmed;
  }

  return null;
};

export const fallbackStructuralSelector = (tag: string, role?: string): string => {
  const cleanTag = SAFE_TAG_PATTERN.test(tag.trim().toLowerCase())
    ? tag.trim().toLowerCase()
    : "div";
  const cleanRole = role?.trim().toLowerCase() ?? "";
  if (cleanRole.length > 0 && SAFE_ROLE_PATTERN.test(cleanRole)) {
    return `${cleanTag}[role="${cleanRole}"]`;
  }
  return cleanTag;
};

export const computeReceiptHash = (fields: {
  readonly sequence: number;
  readonly id: string;
  readonly timestamp: string;
  readonly sessionId: string | null;
  readonly agentId: string;
  readonly origin: string;
  readonly action: string;
  readonly toolName: string;
  readonly decision: string;
  readonly reason: string;
  readonly argsRedacted: Record<string, unknown>;
  readonly ok: boolean;
  readonly error: string | null;
  readonly prevHash: string;
}): string => sha256Hex(canonicalJson(fields));

export const isWheelhouseGhostPartition = (partition: string): boolean =>
  !partition.startsWith("persist:") && /^ghost-[A-Za-z0-9_-]{8,}$/.test(partition);

export const DEFAULT_HARD_BLOCKED_ORIGINS: ReadonlyArray<string> = [
  "1password.com",
  "bitwarden.com",
  "dashlane.com",
  "lastpass.com",
  "keepersecurity.com",
  "nordpass.com",
  "authy.com",
  "duo.com",
  "chase.com",
  "wellsfargo.com",
  "bankofamerica.com",
  "citi.com",
  "americanexpress.com",
  "capitalone.com",
  "schwab.com",
  "fidelity.com",
  "vanguard.com",
  "paypal.com",
  "venmo.com",
  "cash.app",
  "coinbase.com",
  "kraken.com",
  "stripe.com",
  "mercury.com",
  "brex.com",
  "ramp.com",
  "wise.com",
  "plaid.com",
];

export const DEFAULT_SENSITIVE_CONTROL_KEYWORDS: ReadonlyArray<string> = [
  "pay",
  "transfer",
  "wire",
  "send money",
  "confirm purchase",
  "place order",
  "checkout",
  "charge",
  "refund",
  "delete account",
  "close account",
  "revoke",
  "deactivate",
  "factory reset",
  "uninstall",
  "authorize payment",
];

export interface SharedPolicyRule {
  readonly id: string;
  readonly originPattern: string;
  readonly action: string;
  readonly mode: "allow" | "approve" | "deny";
  readonly reason: string;
}

export interface SharedPolicyEvaluationInput {
  readonly killSwitch: {
    readonly globalRevoked: boolean;
    readonly revokedSessions: ReadonlyArray<string>;
    readonly reason: string | null;
  };
  readonly rules: ReadonlyArray<SharedPolicyRule>;
  readonly hardBlockedOrigins: ReadonlyArray<string>;
  readonly sensitiveKeywords: ReadonlyArray<string>;
  readonly sessionId?: string | undefined;
  readonly origin: string;
  readonly action: string;
  readonly targetLabel?: string | undefined;
  readonly tryConsumeToken: (parsedOrigin: string, action: string) => boolean;
}

export interface SharedPolicyEvaluationOutcome {
  readonly decision: "allow" | "approve" | "deny";
  readonly reason: string;
  readonly matchedRuleId: string | null;
  readonly hardBlocked: boolean;
  readonly killSwitchActive: boolean;
}

const modeTieRank = (mode: SharedPolicyRule["mode"]): number => {
  switch (mode) {
    case "deny":
      return 3;
    case "approve":
      return 2;
    case "allow":
      return 1;
  }
};

const findBestMatchingPolicyRule = (
  rules: ReadonlyArray<SharedPolicyRule>,
  parsedTarget: ParsedPolicyTarget,
  action: string,
): SharedPolicyRule | null => {
  let best: { readonly rule: SharedPolicyRule; readonly rank: number } | null = null;
  for (const rule of rules) {
    if (rule.action !== "*" && rule.action !== action) continue;
    if (!matchesPolicyRulePattern(parsedTarget, rule.originPattern)) continue;
    const parsedPattern = parsePolicyRulePattern(rule.originPattern);
    const hostRank =
      parsedPattern?.kind === "exact" ? 4 : parsedPattern?.kind === "wildcard" ? 2 : 1;
    const actionRank = rule.action === action ? 2 : 1;
    const rank = hostRank * 100 + actionRank * 10 + modeTieRank(rule.mode);
    if (best === null || rank > best.rank) {
      best = { rule, rank };
    }
  }
  return best?.rule ?? null;
};

export const evaluatePolicyCore = (
  input: SharedPolicyEvaluationInput,
): SharedPolicyEvaluationOutcome => {
  const sessionRevoked =
    input.sessionId !== undefined && input.killSwitch.revokedSessions.includes(input.sessionId);

  if (input.killSwitch.globalRevoked || sessionRevoked) {
    return {
      decision: "deny",
      reason: input.killSwitch.reason ?? "Blocked because the kill-switch is active.",
      matchedRuleId: "builtin:kill-switch",
      hardBlocked: false,
      killSwitchActive: true,
    };
  }

  const parsed = parsePolicyTargetUrl(input.origin);
  if (!parsed.ok) {
    return {
      decision: "deny",
      reason: parsed.reason,
      matchedRuleId: "builtin:invalid-origin",
      hardBlocked: false,
      killSwitchActive: false,
    };
  }

  if (isOriginHardBlockedHost(parsed.host, input.hardBlockedOrigins)) {
    return {
      decision: "deny",
      reason: `Origin "${parsed.host}" is blocked by default for banking, payment, or password protection.`,
      matchedRuleId: `builtin:block:${parsed.host}`,
      hardBlocked: true,
      killSwitchActive: false,
    };
  }

  const matchedRule = findBestMatchingPolicyRule(input.rules, parsed, input.action);
  if (matchedRule !== null && matchedRule.mode === "deny") {
    return {
      decision: "deny",
      reason: matchedRule.reason,
      matchedRuleId: matchedRule.id,
      hardBlocked: false,
      killSwitchActive: false,
    };
  }

  if (parsed.requiresExplicitPolicy && matchedRule === null) {
    return {
      decision: "deny",
      reason: `Origin "${parsed.origin}" (${parsed.classificationReason ?? "restricted origin"}) requires an explicit policy rule.`,
      matchedRuleId: "builtin:local-or-ip",
      hardBlocked: false,
      killSwitchActive: false,
    };
  }

  if (input.action === "money" || input.action === "secret") {
    if (input.tryConsumeToken(parsed.origin, input.action)) {
      return {
        decision: "allow",
        reason: `Verified one-use approval token for ${input.action} action.`,
        matchedRuleId: `builtin:${input.action}`,
        hardBlocked: false,
        killSwitchActive: false,
      };
    }
    return {
      decision: "approve",
      reason:
        input.action === "money"
          ? "Spending money requires explicit approval for every action."
          : "Handling a secret requires explicit approval.",
      matchedRuleId: `builtin:${input.action}`,
      hardBlocked: false,
      killSwitchActive: false,
    };
  }

  if (input.targetLabel !== undefined && input.targetLabel.trim().length > 0) {
    const lower = input.targetLabel.toLowerCase();
    const matchedKeyword = input.sensitiveKeywords.find((keyword) =>
      lower.includes(keyword.toLowerCase()),
    );
    if (matchedKeyword !== undefined) {
      if (input.tryConsumeToken(parsed.origin, input.action)) {
        return {
          decision: "allow",
          reason: `Verified one-use approval token for sensitive control "${matchedKeyword}".`,
          matchedRuleId: `builtin:keyword:${matchedKeyword}`,
          hardBlocked: false,
          killSwitchActive: false,
        };
      }
      return {
        decision: "approve",
        reason: `Control matches sensitive action "${matchedKeyword}" and needs approval.`,
        matchedRuleId: `builtin:keyword:${matchedKeyword}`,
        hardBlocked: false,
        killSwitchActive: false,
      };
    }
  }

  if (matchedRule !== null) {
    if (matchedRule.mode === "approve") {
      if (input.tryConsumeToken(parsed.origin, input.action)) {
        return {
          decision: "allow",
          reason: `Verified one-use approval token for rule ${matchedRule.id}.`,
          matchedRuleId: matchedRule.id,
          hardBlocked: false,
          killSwitchActive: false,
        };
      }
      return {
        decision: "approve",
        reason: matchedRule.reason,
        matchedRuleId: matchedRule.id,
        hardBlocked: false,
        killSwitchActive: false,
      };
    }
    return {
      decision: matchedRule.mode,
      reason: matchedRule.reason,
      matchedRuleId: matchedRule.id,
      hardBlocked: false,
      killSwitchActive: false,
    };
  }

  if (input.action === "read" || input.action === "navigate" || input.action === "teach") {
    return {
      decision: "allow",
      reason: "Permitted by policy firewall.",
      matchedRuleId: null,
      hardBlocked: false,
      killSwitchActive: false,
    };
  }

  if (input.tryConsumeToken(parsed.origin, input.action)) {
    return {
      decision: "allow",
      reason: "Verified one-use approval token.",
      matchedRuleId: null,
      hardBlocked: false,
      killSwitchActive: false,
    };
  }

  return {
    decision: "approve",
    reason: `Action "${input.action}" on ${parsed.host} requires approval.`,
    matchedRuleId: null,
    hardBlocked: false,
    killSwitchActive: false,
  };
};
