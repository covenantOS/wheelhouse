import { describe, expect, it, vi } from "vite-plus/test";

import {
  AUTOMATION_CONTROLLED_FEATURE,
  DISABLE_BLINK_FEATURES_SWITCH,
  chromeAcceptLanguages,
  chromeUserAgent,
  disableAutomationControlled,
  installChromeIdentity,
  installDefaultChromeIdentity,
  keepAppUserAgent,
} from "./chromeIdentity.ts";

const chromiumVersion = "152.0.7977.169";

describe("chromeUserAgent", () => {
  it("names the real Chromium version and no Electron or app token", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const userAgent = chromeUserAgent(platform, chromiumVersion);
      expect(userAgent).toMatch(
        /^Mozilla\/5\.0 \([^)]*\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/152\.0\.0\.0 Safari\/537\.36$/,
      );
      expect(userAgent).not.toMatch(/Electron|T3Code|Wheelhouse|slp-browser/);
    }
  });

  it("uses the platform token Chrome uses", () => {
    expect(chromeUserAgent("darwin", chromiumVersion)).toContain(
      "(Macintosh; Intel Mac OS X 10_15_7)",
    );
    expect(chromeUserAgent("win32", chromiumVersion)).toContain("(Windows NT 10.0; Win64; x64)");
    expect(chromeUserAgent("linux", chromiumVersion)).toContain("(X11; Linux x86_64)");
  });

  it("falls back to a Linux token and a zero major for unknown input", () => {
    expect(chromeUserAgent("aix", "")).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/0.0.0.0 Safari/537.36",
    );
  });
});

describe("chromeAcceptLanguages", () => {
  it("adds the base language the way Chrome does", () => {
    expect(chromeAcceptLanguages("en-US")).toBe("en-US,en");
    expect(chromeAcceptLanguages("pt-BR")).toBe("pt-BR,pt");
  });

  it("leaves a bare language alone and falls back for an empty locale", () => {
    expect(chromeAcceptLanguages("en")).toBe("en");
    expect(chromeAcceptLanguages("  ")).toBe("en-US,en");
  });
});

describe("installChromeIdentity", () => {
  it("sets the user agent and accept languages and registers no request listener", () => {
    const setUserAgent = vi.fn();
    const session = { setUserAgent };
    installChromeIdentity(session, {
      platform: "linux",
      chromiumVersion,
      acceptLanguages: "en-US,en",
    });

    expect(setUserAgent).toHaveBeenCalledWith(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
      "en-US,en",
    );
    expect(Object.keys(session)).toEqual(["setUserAgent"]);
  });
});

describe("installDefaultChromeIdentity", () => {
  it("sets the browser default user agent, which is what a service worker sends", () => {
    const app = { userAgentFallback: "Mozilla/5.0 Electron/44.10.1" };
    installDefaultChromeIdentity(app, { platform: "linux", chromiumVersion });
    expect(app.userAgentFallback).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
    );
  });
});

describe("keepAppUserAgent", () => {
  it("puts one of the app's own windows back on Electron's user agent", () => {
    const setUserAgent = vi.fn();
    keepAppUserAgent({ setUserAgent }, "Mozilla/5.0 Electron/44.10.1");
    expect(setUserAgent).toHaveBeenCalledWith("Mozilla/5.0 Electron/44.10.1");
  });
});

describe("disableAutomationControlled", () => {
  const makeApp = (switches: Record<string, string> = {}) => {
    const values = new Map(Object.entries(switches));
    return {
      commandLine: {
        hasSwitch: (name: string) => values.has(name),
        getSwitchValue: (name: string) => values.get(name) ?? "",
        appendSwitch: vi.fn((name: string, value?: string) => {
          values.set(name, value ?? "");
        }),
      },
    };
  };

  it("disables Blink's automation flag and leaves the app's own user agent alone", () => {
    const app = makeApp();
    disableAutomationControlled(app);
    expect(app.commandLine.appendSwitch).toHaveBeenCalledWith(
      DISABLE_BLINK_FEATURES_SWITCH,
      AUTOMATION_CONTROLLED_FEATURE,
    );
    expect(Object.keys(app)).toEqual(["commandLine"]);
  });

  it("merges into the features already disabled and never repeats the flag", () => {
    const app = makeApp({ "disable-blink-features": "PaintHolding, AutomationControlled" });
    disableAutomationControlled(app);
    expect(app.commandLine.appendSwitch).toHaveBeenCalledWith(
      DISABLE_BLINK_FEATURES_SWITCH,
      "PaintHolding,AutomationControlled",
    );
  });
});
