/**
 * The phishing guard. A secret reference only ever fills a page
 * whose origin is exactly the reference's origin: same scheme, host and port, no embedded
 * credentials. A sibling subdomain, a lookalike host or a frame from another site is refused.
 */

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const normalizeOrigin = (value: string): string | null => {
  try {
    const url = new URL(value);
    if (url.username !== "" || url.password !== "") return null;
    if (url.protocol === "https:") return url.origin;
    if (url.protocol === "http:" && LOOPBACK.has(url.hostname)) return url.origin;
    return null;
  } catch {
    return null;
  }
};

/** True only when both sides normalize and match exactly. */
export const originsMatchExactly = (frameOrigin: string, referenceOrigin: string): boolean => {
  const frame = normalizeOrigin(frameOrigin);
  const reference = normalizeOrigin(referenceOrigin);
  return frame !== null && reference !== null && frame === reference;
};
