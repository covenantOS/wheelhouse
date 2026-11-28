import { describe, expect, it } from "vite-plus/test";

import { fingerprintVariants, makeFingerprintKey, fingerprintsOf } from "./fingerprint.ts";
import {
  REDACTED,
  REDACTED_TOO_DEEP,
  REDACTED_TOO_LARGE,
  makeSecretRegistry,
  redactErrorMessage,
  redactPageSnapshot,
  redactSensitiveJson,
  redactSensitiveText,
} from "./redact.ts";

const PASSWORD = "correct-Horse-91";

const nest = (depth: number, leaf: unknown): unknown => {
  let value = leaf;
  for (let index = 0; index < depth; index += 1) value = { wrap: value };
  return value;
};

describe("redaction fails closed at its limits", () => {
  it("withholds a value nested past the depth limit instead of returning it raw", () => {
    const out = JSON.stringify(redactSensitiveJson(nest(30, "ssn 078-05-1120")));
    expect(out).not.toContain("078-05-1120");
    expect(out).toContain(REDACTED_TOO_DEEP);
  });

  it("withholds a page snapshot field nested past the depth limit", () => {
    const deep = nest(30, { type: "password", value: "hunter2hunter2" });
    const out = JSON.stringify(redactPageSnapshot({ tree: deep }));
    expect(out).not.toContain("hunter2hunter2");
  });

  it("withholds what lies past the size budget", () => {
    const registry = makeSecretRegistry();
    const big = Array.from({ length: 30_000 }, (_, index) => ({ index, note: "x" }));
    const out = redactSensitiveJson({ big, tail: "078-05-1120" }, registry, {
      maxNodes: 1_000,
      maxChars: 50_000,
      maxDepth: 24,
    });
    const text = JSON.stringify(out);
    expect(text).not.toContain("078-05-1120");
    expect(text).toContain(REDACTED_TOO_LARGE);
  });

  it("cuts an oversized string without returning an unexamined tail", () => {
    const registry = makeSecretRegistry();
    registry.add(PASSWORD);
    const text = `${"a".repeat(5_000)}${PASSWORD}${"b".repeat(5_000)}`;
    const out = redactSensitiveText(text, registry, { maxChars: 5_008 });
    expect(out).not.toContain(PASSWORD.slice(0, 8));
    expect(out).toContain(REDACTED_TOO_LARGE);
  });

  it("drops a sensitive key whatever the value's shape, split or nested", () => {
    const split = [...PASSWORD];
    const out = JSON.stringify(
      redactSensitiveJson({ password: split, otp: { a: "12", b: "34", c: "56" } }),
    );
    expect(out).not.toContain('"c","o","r"');
    expect(out).not.toMatch(/"12"|"34"|"56"/);
  });

  it("scrubs registered values out of object keys and numbers", () => {
    const registry = makeSecretRegistry();
    registry.add(PASSWORD);
    registry.add("482913");
    const out = JSON.stringify(
      redactSensitiveJson({ [PASSWORD]: 1, code: 7, n: 482913 }, registry),
    );
    expect(out).not.toContain(PASSWORD);
    expect(out).not.toContain("482913");
  });

  it("scrubs error text the same way and bounds its length", () => {
    const registry = makeSecretRegistry();
    registry.add(PASSWORD);
    const message = redactErrorMessage(`Error: ${PASSWORD} ${"z".repeat(10_000)}`, registry);
    expect(message).not.toContain(PASSWORD);
    expect(message.length).toBeLessThanOrEqual(2_100);
  });
});

describe("fingerprint registry", () => {
  it("finds a value it only knows by fingerprint, plain and encoded", () => {
    const key = makeFingerprintKey();
    const registry = makeSecretRegistry();
    registry.addFingerprints(fingerprintsOf(PASSWORD, key), key);
    const encodings = fingerprintVariants(PASSWORD);
    expect(encodings.length).toBeGreaterThanOrEqual(6);
    for (const encoded of encodings) {
      const out = redactSensitiveText(`value: <${encoded}> end`, registry);
      expect(out).not.toContain(encoded);
      expect(out).toContain(REDACTED);
    }
    expect(redactSensitiveText("nothing secret here", registry)).toBe("nothing secret here");
  });

  it("keeps no plaintext of a fingerprinted value", () => {
    const key = makeFingerprintKey();
    const registry = makeSecretRegistry();
    const prints = fingerprintsOf(PASSWORD, key);
    registry.addFingerprints(prints, key);
    expect(JSON.stringify(prints)).not.toContain(PASSWORD);
    expect(JSON.stringify(prints)).not.toContain(Buffer.from(PASSWORD).toString("base64"));
  });

  it("matches the desktop's fingerprint of a known vector", () => {
    const key = { a: 1_234_567, b: 7_654_321 };
    expect(fingerprintsOf("hunter2!", key)[0]).toBe(KNOWN_VECTOR);
  });
});

const KNOWN_VECTOR = "8:z2mscq:8md08h";
