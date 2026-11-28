import { describe, expect, it } from "vite-plus/test";

import {
  REDACTED,
  looksLikeCardNumber,
  luhnValid,
  makeSecretRegistry,
  redactPageSnapshot,
  redactSensitiveJson,
  redactSensitiveText,
} from "./redact.ts";
import { normalizeOrigin, originsMatchExactly } from "./originGuard.ts";

describe("redactSensitiveText", () => {
  it("masks Luhn-valid card numbers and keeps the last four", () => {
    expect(redactSensitiveText("Card 4242 4242 4242 4242 on file")).toBe(
      "Card [card ending 4242] on file",
    );
    expect(redactSensitiveText("amex 3782-822463-10005")).not.toContain("3782");
  });

  it("leaves digit runs that are not cards alone", () => {
    expect(redactSensitiveText("order 1731000000000 and 4242 4242 4242 4243")).toBe(
      "order 1731000000000 and 4242 4242 4242 4243",
    );
    expect(luhnValid("4242424242424242")).toBe(true);
    expect(looksLikeCardNumber("1731000000000")).toBe(false);
  });

  it("masks SSNs, JWTs, bearer tokens and API key shapes", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N";
    const text = [
      "ssn 123-45-6789",
      "Social Security Number: 123456789",
      jwt,
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789",
      "key sk-abcdefghijklmnopqrstuvwxyz",
      "AKIAIOSFODNN7EXAMPLE",
      "api_key=Zm9vYmFyYmF6cXV4MTIzNDU2",
    ].join("\n");
    const out = redactSensitiveText(text);
    for (const leaked of [
      "123-45-6789",
      "123456789",
      jwt,
      "abcdefghijklmnopqrstuvwxyz0123456789",
      "sk-abcdefghijklmnopqrstuvwxyz",
      "AKIAIOSFODNN7EXAMPLE",
      "Zm9vYmFyYmF6cXV4MTIzNDU2",
    ]) {
      expect(out).not.toContain(leaked);
    }
  });

  it("scrubs the exact values a run used, longest first", () => {
    const registry = makeSecretRegistry();
    registry.add("hunter2-longer");
    registry.add("hunter2");
    registry.add("ab");
    const out = redactSensitiveText("pw hunter2-longer and hunter2 and ab", registry);
    expect(out).toBe(`pw ${REDACTED} and ${REDACTED} and ab`);
  });
});

describe("redactSensitiveJson", () => {
  it("drops the value of sensitive keys at any depth", () => {
    const out = redactSensitiveJson({
      user: "will",
      password: "p4ss",
      nested: [{ token: "t0k3n", ok: 1 }],
      otp: 123456,
    });
    expect(JSON.stringify(out)).not.toMatch(/p4ss|t0k3n|123456/);
    expect(out.user).toBe("will");
  });
});

describe("redactPageSnapshot", () => {
  it("blanks password, one-time-code and card fields and scrubs visible text", () => {
    const registry = makeSecretRegistry();
    registry.add("654321");
    const snapshot = {
      visibleText: "Pay with 4111 1111 1111 1111. Code 654321. SSN 078-05-1120",
      interactiveElements: [
        { tag: "input", type: "password", name: "pw", value: "hunter2" },
        { tag: "input", autocomplete: "one-time-code", value: "654321" },
        { tag: "input", role: "textbox", name: "Card number", value: "4111111111111111" },
        { tag: "input", role: "textbox", name: "Email", value: "a@example.com" },
      ],
    };
    const out = JSON.stringify(redactPageSnapshot(snapshot, registry));
    expect(out).not.toMatch(/hunter2|654321|4111|078-05-1120/);
    expect(out).toContain("a@example.com");
  });
});

describe("origin guard", () => {
  it("matches origins exactly and refuses lookalikes", () => {
    expect(originsMatchExactly("https://app.example.com/login", "https://app.example.com")).toBe(
      true,
    );
    expect(originsMatchExactly("https://app.example.com", "https://example.com")).toBe(false);
    expect(originsMatchExactly("https://example.com.evil.test", "https://example.com")).toBe(false);
    expect(originsMatchExactly("http://example.com", "https://example.com")).toBe(false);
    expect(originsMatchExactly("https://example.com:8443", "https://example.com")).toBe(false);
    expect(originsMatchExactly("https://user:pw@example.com", "https://example.com")).toBe(false);
    expect(originsMatchExactly("https://exаmple.com", "https://example.com")).toBe(false);
    expect(normalizeOrigin("http://localhost:3000/x")).toBe("http://localhost:3000");
    expect(normalizeOrigin("http://intranet.local")).toBeNull();
  });
});
