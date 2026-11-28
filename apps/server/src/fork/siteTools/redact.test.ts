import { describe, expect, it } from "vite-plus/test";

import { isFullyRedacted, redactJson } from "./redact.ts";

describe("redactJson", () => {
  it("blanks values under secret-looking keys at any depth", () => {
    const out = redactJson({
      user: "will",
      auth: {
        token: "tok_live_123",
        nested: { refreshToken: "abc", depth: 3 },
      },
      card: { card_number: "4242", cvv: "999" },
      items: [{ session: "s_1", name: "ok" }],
    }) as Record<string, unknown>;
    expect(JSON.stringify(out)).not.toContain("tok_live_123");
    expect(JSON.stringify(out)).not.toContain("4242");
    expect(out["user"] as string).toBe("will");
    expect(isFullyRedacted(out)).toBe(true);
  });

  it("redacts JWTs and long opaque strings even under innocent keys", () => {
    const out = redactJson({
      note: `eyJ${"x".repeat(60)}`,
      opaque: "a".repeat(64),
      id: "c_100",
      count: 42,
    }) as Record<string, unknown>;
    expect(out["note"]).toBe("[secret]");
    expect(out["opaque"]).toBe("[secret]");
    expect(out["id"]).toBe("c_100");
    expect(out["count"]).toBe(42);
  });

  it("keeps schema shape: secret strings stay strings, numbers stay numbers", () => {
    const out = redactJson({
      password: "hunter2",
      pin: 4321,
      credentials: { rotate: true },
      remember: true,
      payload: { body: "hello", secret: { deep: "x" } },
    }) as Record<string, unknown>;
    expect(out["password"]).toBe("[secret]");
    expect(out["pin"]).toBe(0);
    expect((out["credentials"] as Record<string, unknown>)["rotate"]).toBe(false);
    expect(out["remember"]).toBe(true);
    const payload = out["payload"] as Record<string, unknown>;
    expect(payload["body"]).toBe("hello");
    expect(isFullyRedacted(out)).toBe(true);
  });
});
