import { describe, expect, it } from "vite-plus/test";

import { isGoogleAccountUrl, isGoogleSignInBlockedPage } from "./googleSignIn.ts";

describe("isGoogleAccountUrl", () => {
  it("matches Google's account hosts and their subdomains only", () => {
    expect(isGoogleAccountUrl("https://accounts.google.com/signin")).toBe(true);
    expect(isGoogleAccountUrl("https://accounts.google.co.uk/")).toBe(true);
    expect(isGoogleAccountUrl("https://mail.google.com/")).toBe(false);
    expect(isGoogleAccountUrl("https://notaccounts.google.com.example/")).toBe(false);
    expect(isGoogleAccountUrl("not a url")).toBe(false);
  });
});

describe("isGoogleSignInBlockedPage", () => {
  it("recognises Google's refusal page on an account host", () => {
    expect(
      isGoogleSignInBlockedPage({
        url: "https://accounts.google.com/signin",
        title: "Couldn't sign you in",
      }),
    ).toBe(true);
    expect(
      isGoogleSignInBlockedPage({
        url: "https://accounts.google.com/signin",
        title: "This browser or app may not be secure",
      }),
    ).toBe(true);
  });

  it("ignores the same title anywhere else", () => {
    expect(
      isGoogleSignInBlockedPage({ url: "https://example.com/", title: "Couldn't sign you in" }),
    ).toBe(false);
    expect(
      isGoogleSignInBlockedPage({ url: "https://accounts.google.com/signin", title: "Sign in" }),
    ).toBe(false);
  });
});
