const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const OPAQUE_SCHEME =
  /^(?:about|blob|chrome|chrome-extension|data|edge|file|javascript|mailto|view-source|vscode|ws|wss|ftp|sftp|ssh|tel):/i;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const HOSTLIKE = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
const CREDENTIAL_PATTERNS: ReadonlyArray<RegExp> = [
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant|or)?[-_]?[A-Za-z0-9]{16,}/i,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{12,}/,
  /\bAIza[0-9A-Za-z_-]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:password|passwd|pwd|passcode|secret|token|api[-_ ]?key|access[-_ ]?key|auth|authorization|bearer|credential|session[-_ ]?id|otp|cvv|cvc)\s*[:=]\s*\S+/i,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
  /\b[^\s/:@]+:[^\s/@]{3,}@[^\s/]+/,
  /\b[0-9a-f]{32,}\b/i,
  /\b[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/_-])/,
  /\b\d{3}-\d{2}-\d{4}\b/,
];

const luhn = (digits: string): boolean => {
  let sum = 0;
  let alternate = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let value = Number(digits[index]);
    if (alternate) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    alternate = !alternate;
  }
  return sum % 10 === 0;
};

const looksLikeCardNumber = (text: string): boolean =>
  [...text.matchAll(/\b\d(?:[ -]?\d){12,18}\b/g)].some((match) =>
    luhn(match[0].replace(/[ -]/g, "")),
  );

const hostOf = (token: string): string => {
  const withoutScheme = token.replace(SCHEME, "").replace(/^\/\//, "");
  const authority = withoutScheme.split(/[/?#]/, 1)[0] ?? "";
  const afterUser = authority.includes("@") ? authority.slice(authority.lastIndexOf("@") + 1) : "";
  const hostPort = afterUser === "" ? authority : afterUser;
  if (hostPort.startsWith("[")) return hostPort;
  return hostPort.replace(/:\d*$/, "");
};

const tokenIsUrlLike = (token: string): boolean => {
  if (SCHEME.test(token) || OPAQUE_SCHEME.test(token) || token.startsWith("//")) return true;
  if (token.startsWith("www.")) return true;
  const host = hostOf(token);
  if (IPV4.test(host) || host.startsWith("[")) return true;
  if (/^[^\s/?#]+:\d{2,5}(?:[/?#]\S*)?$/.test(token)) return true;
  return HOSTLIKE.test(host);
};

/**
 * Typed text that is a web address (any host, so private hosts and credential-bearing links too)
 * or looks like a credential: such input never leaves the browser as a suggestion query.
 */
export const suggestionQuerySensitive = (query: string): boolean => {
  const text = query.trim();
  if (text === "") return false;
  if (CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text))) return true;
  if (looksLikeCardNumber(text)) return true;
  return text.split(/\s+/).some(tokenIsUrlLike);
};
