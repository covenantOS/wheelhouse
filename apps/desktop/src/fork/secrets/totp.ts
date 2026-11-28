/**
 * RFC 6238 time-based one-time passwords. Seeds are base32 (the authenticator key) or a full
 * `otpauth://` URL as Bitwarden exports it. The seed stays in the desktop main process; only the
 * resulting code is typed.
 */
export type TotpAlgorithm = "SHA1" | "SHA256" | "SHA512";

export interface TotpSecret {
  readonly secret: string;
  readonly algorithm: TotpAlgorithm;
  readonly digits: number;
  readonly period: number;
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const base32Decode = (input: string): Uint8Array => {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error("Not a base32 key.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
};

export const parseTotpSecret = (text: string): TotpSecret | null => {
  const raw = text.trim();
  try {
    if (raw.toLowerCase().startsWith("otpauth://")) {
      const url = new URL(raw);
      const secret = url.searchParams.get("secret");
      if (secret === null) return null;
      const algorithm = (url.searchParams.get("algorithm") ?? "SHA1").toUpperCase();
      const digits = Number(url.searchParams.get("digits") ?? "6");
      const period = Number(url.searchParams.get("period") ?? "30");
      if (!["SHA1", "SHA256", "SHA512"].includes(algorithm)) return null;
      if (![6, 7, 8].includes(digits) || !(period >= 10 && period <= 120)) return null;
      base32Decode(secret);
      return { secret, algorithm: algorithm as TotpAlgorithm, digits, period };
    }
    base32Decode(raw);
    return raw.length >= 8 ? { secret: raw, algorithm: "SHA1", digits: 6, period: 30 } : null;
  } catch {
    return null;
  }
};

const HMAC_HASH: Record<TotpAlgorithm, string> = {
  SHA1: "SHA-1",
  SHA256: "SHA-256",
  SHA512: "SHA-512",
};

export const totpAt = async (seed: TotpSecret, atMs: number): Promise<string> => {
  const counter = Math.floor(atMs / 1000 / seed.period);
  const message = new Uint8Array(8);
  new DataView(message.buffer).setBigUint64(0, BigInt(counter));
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    base32Decode(seed.secret).slice(),
    { name: "HMAC", hash: HMAC_HASH[seed.algorithm] },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", key, message));
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(binary % 10 ** seed.digits).padStart(seed.digits, "0");
};

/** Milliseconds left in the current step; the broker waits for a fresh one when under a second. */
export const msLeftInStep = (seed: TotpSecret, atMs: number): number =>
  seed.period * 1000 - (atMs % (seed.period * 1000));
