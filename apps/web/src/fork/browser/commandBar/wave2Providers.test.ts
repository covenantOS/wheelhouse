import type { BrowserWindowId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { forkCommandProviders } from "../../slots";
import { WAVE2_CONTRIBUTIONS } from "../../wave2";
import { searchCommandBarProviders } from "./providers";

const search = (query: string) =>
  searchCommandBarProviders(forkCommandProviders(WAVE2_CONTRIBUTIONS), {
    windowId: "window-1" as BrowserWindowId,
    query,
    signal: new AbortController().signal,
  });

describe("wave 2 command bar providers", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists "mission" and "/" personas for matching queries', async () => {
    const results = await search("/seo");
    const providers = new Set(results.map((result) => result.providerId));
    expect(providers).toContain("personas");
    expect(
      results.some((result) => result.providerId === "personas" && /seo/i.test(result.title)),
    ).toBe(true);
    expect(results.every((result) => result.title.trim() !== "")).toBe(true);
  });

  it('lists every persona for a bare "/" and no non-persona command', async () => {
    const results = await search("/");
    expect(results.filter((result) => result.providerId === "personas").length).toBeGreaterThan(1);
    expect(results.some((result) => result.providerId === "mission")).toBe(false);
  });

  it("excludes slash-only personas on ordinary command queries", async () => {
    const results = await search("mission");
    expect(results.some((result) => result.providerId === "mission")).toBe(true);
    expect(results.some((result) => result.providerId === "personas")).toBe(false);
  });

  it("offers mission control by name and by view", async () => {
    expect(
      (await search("mission"))
        .filter((result) => result.providerId === "mission")
        .map((result) => result.title),
    ).toContain("Mission control");
    expect((await search("mission board")).map((result) => result.title)).toContain(
      "Mission control: Board",
    );
  });
});
