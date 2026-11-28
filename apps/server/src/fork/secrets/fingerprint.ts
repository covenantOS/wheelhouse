/**
 * Keyed rolling fingerprints: the server learns a desktop secret only as `length:hash1:hash2`
 * under its own per-process key and scans model-bound text for matching windows. The desktop
 * twin is `apps/desktop/src/fork/secrets/fingerprint.ts`; both tests pin one known vector.
 */
import * as SecureRandom from "effect/crypto/SecureRandom";

export interface FingerprintKey {
  readonly a: number;
  readonly b: number;
}

const P1 = 2_147_483_647;
const P2 = 1_000_000_007;
const MIN_FINGERPRINT_LENGTH = 4;
const MAX_FINGERPRINT_LENGTH = 1_024;

const mulmod = (left: number, right: number, modulus: number): number =>
  (((((left * (right >>> 16)) % modulus) * 65_536) % modulus) + left * (right & 0xffff)) % modulus;

const randomBase = (modulus: number): number => {
  const bytes = Buffer.from(SecureRandom.randomBytesUnsafe(4)).readUInt32BE(0);
  return 257 + (bytes % (modulus - 300));
};

export const makeFingerprintKey = (): FingerprintKey => ({ a: randomBase(P1), b: randomBase(P2) });

export const encodeFingerprintKey = (key: FingerprintKey): string => `${key.a}.${key.b}`;

const hashOf = (text: string, base: number, modulus: number): number => {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (mulmod(hash, base, modulus) + text.charCodeAt(index)) % modulus;
  }
  return hash;
};

const fingerprintOf = (text: string, key: FingerprintKey): string =>
  `${text.length}:${hashOf(text, key.a, P1).toString(36)}:${hashOf(text, key.b, P2).toString(36)}`;

const toBase64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

/** The plain value and the encodings a page or script is likeliest to produce of it. */
export const fingerprintVariants = (value: string): ReadonlyArray<string> => {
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

/** The fingerprints of a value and its encodings; the first is the plain value's. */
export const fingerprintsOf = (value: string, key: FingerprintKey): ReadonlyArray<string> =>
  fingerprintVariants(value).map((variant) => fingerprintOf(variant, key));

interface ParsedFingerprint {
  readonly length: number;
  readonly h1: number;
  readonly h2: number;
}

export const parseFingerprint = (text: string): ParsedFingerprint | null => {
  const match = /^(\d{1,4}):([0-9a-z]{1,8}):([0-9a-z]{1,8})$/.exec(text);
  if (match === null) return null;
  const length = Number(match[1]);
  if (length < MIN_FINGERPRINT_LENGTH || length > MAX_FINGERPRINT_LENGTH) return null;
  return { length, h1: Number.parseInt(match[2]!, 36), h2: Number.parseInt(match[3]!, 36) };
};

const powmod = (base: number, exponent: number, modulus: number): number => {
  let result = 1;
  for (let index = 0; index < exponent; index += 1) result = mulmod(result, base, modulus);
  return result;
};

/**
 * Every `[start, end)` window of `text` whose fingerprint is in `prints`, by one rolling pass
 * per distinct length.
 */
export const findFingerprintedRanges = (
  text: string,
  prints: ReadonlyMap<number, ReadonlySet<string>>,
  key: FingerprintKey,
): ReadonlyArray<readonly [number, number]> => {
  const ranges: Array<readonly [number, number]> = [];
  for (const [length, wanted] of prints) {
    if (length > text.length || wanted.size === 0) continue;
    const top1 = powmod(key.a, length - 1, P1);
    const top2 = powmod(key.b, length - 1, P2);
    let h1 = 0;
    let h2 = 0;
    for (let index = 0; index < text.length; index += 1) {
      if (index >= length) {
        const out = text.charCodeAt(index - length);
        h1 = (h1 - mulmod(out, top1, P1) + P1) % P1;
        h2 = (h2 - mulmod(out, top2, P2) + P2) % P2;
      }
      const code = text.charCodeAt(index);
      h1 = (mulmod(h1, key.a, P1) + code) % P1;
      h2 = (mulmod(h2, key.b, P2) + code) % P2;
      if (index >= length - 1 && wanted.has(`${h1}:${h2}`)) {
        ranges.push([index - length + 1, index + 1]);
      }
    }
  }
  return ranges;
};
