/**
 * The desktop half of the server's keyed rolling fingerprints
 * (`apps/server/src/fork/secrets/fingerprint.ts`): the broker reports a filled value to the
 * server only as `length:hash1:hash2` of the value and its common encodings, under the key the
 * server put on the job. Both files pin the same known vector in their tests.
 */
interface FingerprintKey {
  readonly a: number;
  readonly b: number;
}

const P1 = 2_147_483_647;
const P2 = 1_000_000_007;
const MIN_FINGERPRINT_LENGTH = 4;
const MAX_FINGERPRINT_LENGTH = 1_024;

const mulmod = (left: number, right: number, modulus: number): number =>
  (((((left * (right >>> 16)) % modulus) * 65_536) % modulus) + left * (right & 0xffff)) % modulus;

const hashOf = (text: string, base: number, modulus: number): number => {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (mulmod(hash, base, modulus) + text.charCodeAt(index)) % modulus;
  }
  return hash;
};

export const parseFingerprintKey = (text: unknown): FingerprintKey | null => {
  if (typeof text !== "string") return null;
  const match = /^(\d{3,10})\.(\d{3,10})$/.exec(text);
  if (match === null) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  return a > 256 && a < P1 && b > 256 && b < P2 ? { a, b } : null;
};

const toBase64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

const variantsOf = (value: string): ReadonlyArray<string> => {
  const codes = [...value].map((char) => char.codePointAt(0) ?? 0);
  const hex = Buffer.from(value, "utf8").toString("hex");
  const variants = [
    value,
    toBase64(value),
    toBase64(value).replace(/=+$/, ""),
    toBase64(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""),
    hex,
    hex.toUpperCase(),
    codes.join(","),
    codes.join(", "),
    encodeURIComponent(value),
    [...value].toReversed().join(""),
  ];
  return [...new Set(variants)].filter(
    (variant) =>
      variant.length >= MIN_FINGERPRINT_LENGTH && variant.length <= MAX_FINGERPRINT_LENGTH,
  );
};

/** The fingerprints of a filled value and its encodings; the first is the plain value's. */
export const fingerprintsOf = (value: string, key: FingerprintKey): ReadonlyArray<string> =>
  variantsOf(value).map(
    (variant) =>
      `${variant.length}:${hashOf(variant, key.a, P1).toString(36)}:${hashOf(variant, key.b, P2).toString(36)}`,
  );
