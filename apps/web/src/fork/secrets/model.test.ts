import { describe, expect, it } from "vite-plus/test";

import type { OtpSiteSettings } from "@t3tools/contracts";

import { moveSource, newSettings, normalizeSiteInput, orderSummary, toggleSource } from "./model";

const settings = (overrides: Partial<OtpSiteSettings> = {}): OtpSiteSettings => ({
  ...newSettings("https://login.acme.test"),
  ...overrides,
});

describe("two-factor model", () => {
  it("summarizes the order in plain words", () => {
    expect(
      orderSummary(settings({ order: ["totp", "email", "human"], emailSenderDomain: "acme.test" })),
    ).toBe("authenticator, then email from acme.test, then ask me");
    expect(orderSummary(settings({ order: ["sms"] }))).toBe("text");
  });

  it("reorders and toggles sources without emptying the list", () => {
    expect(moveSource(["totp", "email", "sms"], "sms", -1)).toEqual(["totp", "sms", "email"]);
    expect(moveSource(["totp", "email"], "totp", -1)).toEqual(["totp", "email"]);
    expect(toggleSource(["totp", "email"], "email")).toEqual(["totp"]);
    expect(toggleSource(["totp"], "totp")).toEqual(["totp"]);
    expect(toggleSource(["email", "totp"], "sms")).toEqual(["email", "totp", "sms"]);
  });

  it("normalizes a typed site to an https origin", () => {
    expect(normalizeSiteInput("login.acme.test/signin?x=1")).toBe("https://login.acme.test");
    expect(normalizeSiteInput(" https://app.test ")).toBe("https://app.test");
    expect(normalizeSiteInput("http://app.test")).toBeNull();
    expect(normalizeSiteInput("localhost")).toBeNull();
    expect(normalizeSiteInput("")).toBeNull();
  });
});
