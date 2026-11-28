// @effect-diagnostics extendsNativeError:off - The import maps this to a tagged error at its boundary.
// @effect-diagnostics nodeBuiltinImport:off - `node:crypto` implements Chromium's OSCrypt
// AES-256-GCM record format; Effect has no equivalent.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { ChildProcessSpawner } from "effect/process";

import {
  decodeWindowsWrappedKey,
  unwrapWindowsDpapiKey,
} from "../../../preview/BrowserImport/ChromiumKeys.ts";

/**
 * Chromium's Windows password records: `v10` + 12-byte nonce + AES-256-GCM ciphertext + 16-byte
 * tag, keyed by the 32-byte key in `Local State`'s `os_crypt.encrypted_key` after DPAPI unwrap.
 * The plaintext is UTF-16LE because `LoginDatabase` encrypts through `EncryptString16`. DPAPI
 * unwrap reuses T3's PowerShell call in `ChromiumKeys.ts`, so there is no native binding to build.
 */

const V10_PREFIX = "v10";
const V20_PREFIX = "v20";
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;

export type WindowsPasswordKeyFailure = "app-bound" | "read-failed";

export class WindowsPasswordKeyError extends Error {
  override readonly name = "WindowsPasswordKeyError";
  readonly reason: WindowsPasswordKeyFailure;

  constructor(reason: WindowsPasswordKeyFailure) {
    super(
      reason === "app-bound"
        ? "Arc's password key uses app-bound encryption this process cannot read."
        : "Arc's password key could not be read.",
    );
    this.reason = reason;
  }
}

export interface WindowsLocalState {
  /** Base64 of `DPAPI` + the DPAPI-wrapped AES key. */
  readonly encryptedKey: string | null;
  /** Present when Chromium moved to app-bound encryption, which needs Arc's own identity. */
  readonly appBoundEncryptedKey: string | null;
}

export const parseWindowsLocalState = (text: string): WindowsLocalState => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WindowsPasswordKeyError("read-failed");
  }
  const osCrypt =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { os_crypt?: unknown }).os_crypt
      : undefined;
  const field = (name: string): string | null => {
    const value =
      typeof osCrypt === "object" && osCrypt !== null
        ? (osCrypt as Record<string, unknown>)[name]
        : undefined;
    return typeof value === "string" && value !== "" ? value : null;
  };
  return {
    encryptedKey: field("encrypted_key"),
    appBoundEncryptedKey: field("app_bound_encrypted_key"),
  };
};

/** True when Arc encrypts new records with app-bound encryption, so only a CSV export can be read. */
export const passwordsNeedCsv = (localState: WindowsLocalState): boolean =>
  localState.appBoundEncryptedKey !== null;

const decodeUtf16Le = (bytes: Buffer): string | null => {
  if (bytes.length === 0 || bytes.length % 2 !== 0) return null;
  const text = bytes.toString("utf16le");
  // A UTF-16LE decode of UTF-8 bytes yields replacement characters or NULs.
  return text.includes("\u0000") || text.includes("\uFFFD") ? null : text;
};

const decodePlaintext = (bytes: Buffer): string | null => {
  const utf16 = decodeUtf16Le(bytes);
  if (utf16 !== null) return utf16;
  const utf8 = bytes.toString("utf8");
  return utf8.includes("\uFFFD") ? null : utf8;
};

/**
 * Decrypts one `password_value`. Returns null for a record this key cannot open, which the
 * import counts as a warning rather than a failure.
 */
export const decryptV10 = (blob: Uint8Array, key: Buffer): string | null => {
  if (key.length !== KEY_LENGTH) return null;
  const buffer = Buffer.from(blob);
  if (buffer.length < V10_PREFIX.length + NONCE_LENGTH + TAG_LENGTH) return null;
  const prefix = buffer.subarray(0, V10_PREFIX.length).toString("latin1");
  if (prefix !== V10_PREFIX) return null;
  const body = buffer.subarray(V10_PREFIX.length);
  const nonce = body.subarray(0, NONCE_LENGTH);
  const ciphertext = body.subarray(NONCE_LENGTH, body.length - TAG_LENGTH);
  const tag = body.subarray(body.length - TAG_LENGTH);
  try {
    const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decodePlaintext(plaintext);
  } catch {
    return null;
  }
};

/** Encrypts a value the way Chromium does, so tests can round-trip without real data. */
export const encryptV10 = (value: string, key: Buffer, nonce: Buffer): Buffer => {
  if (key.length !== KEY_LENGTH) throw new Error("AES-256-GCM needs a 32-byte key");
  if (nonce.length !== NONCE_LENGTH) throw new Error("AES-256-GCM needs a 12-byte nonce");
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(value, "utf16le")), cipher.final()]);
  return Buffer.concat([Buffer.from(V10_PREFIX, "latin1"), nonce, ciphertext, cipher.getAuthTag()]);
};

export const isAppBoundRecord = (blob: Uint8Array): boolean =>
  Buffer.from(blob).subarray(0, V20_PREFIX.length).toString("latin1") === V20_PREFIX;

/** Reads `Local State` and unwraps the DPAPI key. Windows only; the DPAPI call is user-bound. */
export const readWindowsPasswordKey: (
  localStatePath: string,
) => Effect.Effect<
  Buffer,
  WindowsPasswordKeyError,
  FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> = Effect.fn("ArcImport.readWindowsPasswordKey")(function* (localStatePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const text = yield* fileSystem
    .readFileString(localStatePath)
    .pipe(Effect.mapError(() => new WindowsPasswordKeyError("read-failed")));
  const state = yield* Effect.try({
    try: () => parseWindowsLocalState(text),
    catch: () => new WindowsPasswordKeyError("read-failed"),
  });
  if (passwordsNeedCsv(state)) {
    return yield* Effect.fail(new WindowsPasswordKeyError("app-bound"));
  }
  return yield* Effect.gen(function* () {
    const wrapped = yield* decodeWindowsWrappedKey(text);
    return yield* unwrapWindowsDpapiKey(wrapped);
  }).pipe(Effect.mapError(() => new WindowsPasswordKeyError("read-failed")));
});

export type WindowsPasswordKeyServices =
  | FileSystem.FileSystem
  | ChildProcessSpawner.ChildProcessSpawner;
