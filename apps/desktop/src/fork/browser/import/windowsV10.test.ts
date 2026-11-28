// @effect-diagnostics nodeBuiltinImport:off - Generates a throwaway key and nonce.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "vite-plus/test";

import {
  decryptV10,
  encryptV10,
  isAppBoundRecord,
  parseWindowsLocalState,
  passwordsNeedCsv,
} from "./windowsV10.ts";

const key = NodeCrypto.createHash("sha256").update("slp-browser test key").digest();
const nonce = NodeCrypto.createHash("sha256")
  .update("slp-browser test nonce")
  .digest()
  .subarray(0, 12);

describe("Chromium v10 password records", () => {
  it("round-trips a UTF-16LE value", () => {
    const blob = encryptV10("correct horse battery staple", key, nonce);
    expect(blob.subarray(0, 3).toString("latin1")).toBe("v10");
    expect(decryptV10(blob, key)).toBe("correct horse battery staple");
  });

  it("round-trips non-ASCII and empty values", () => {
    expect(decryptV10(encryptV10("p\u00e4ssw\u00f6rd \u{1F511}", key, nonce), key)).toBe(
      "p\u00e4ssw\u00f6rd \u{1F511}",
    );
    expect(decryptV10(encryptV10("", key, nonce), key)).toBe("");
  });

  it("rejects a record encrypted with another key", () => {
    const other = NodeCrypto.createHash("sha256").update("another key").digest();
    expect(decryptV10(encryptV10("secret", other, nonce), key)).toBeNull();
  });

  it("rejects a tampered tag and a truncated record", () => {
    const blob = encryptV10("secret", key, nonce);
    const tampered = Buffer.from(blob);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
    expect(decryptV10(tampered, key)).toBeNull();
    expect(decryptV10(blob.subarray(0, 10), key)).toBeNull();
  });

  it("rejects a key of the wrong length and a non-v10 prefix", () => {
    expect(decryptV10(encryptV10("secret", key, nonce), key.subarray(0, 16))).toBeNull();
    const blob = encryptV10("secret", key, nonce);
    blob.write("v11", 0, "latin1");
    expect(decryptV10(blob, key)).toBeNull();
  });

  it("recognises app-bound records", () => {
    expect(isAppBoundRecord(Buffer.from("v20app-bound", "latin1"))).toBe(true);
    expect(isAppBoundRecord(encryptV10("secret", key, nonce))).toBe(false);
  });
});

describe("Local State", () => {
  it("reads the DPAPI key and reports app-bound encryption", () => {
    const state = parseWindowsLocalState(
      JSON.stringify({ os_crypt: { encrypted_key: "RFBBUEkAAAA=" } }),
    );
    expect(state).toEqual({ encryptedKey: "RFBBUEkAAAA=", appBoundEncryptedKey: null });
    expect(passwordsNeedCsv(state)).toBe(false);

    const appBound = parseWindowsLocalState(
      JSON.stringify({
        os_crypt: { encrypted_key: "RFBBUEkAAAA=", app_bound_encrypted_key: "QVBQQgAAAA==" },
      }),
    );
    expect(passwordsNeedCsv(appBound)).toBe(true);
  });

  it("treats a missing or malformed file as unreadable", () => {
    expect(parseWindowsLocalState(JSON.stringify({}))).toEqual({
      encryptedKey: null,
      appBoundEncryptedKey: null,
    });
    expect(() => parseWindowsLocalState("not json")).toThrow(/could not be read/);
  });
});
