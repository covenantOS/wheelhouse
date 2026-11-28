import { assert, describe, it } from "@effect/vitest";

import { faviconPatch } from "./TabEngine.ts";

describe("faviconPatch", () => {
  it("keeps a known favicon while the same host loads and clears it on another host", () => {
    const hosts = new Map<string, string | null>();
    assert.deepStrictEqual(faviconPatch(hosts, "a", "https://example.com/", null), {});
    assert.deepStrictEqual(
      faviconPatch(hosts, "a", "https://example.com/", "data:image/png;base64,AA"),
      { faviconUrl: "data:image/png;base64,AA" },
    );
    assert.deepStrictEqual(faviconPatch(hosts, "a", "https://example.com/next", null), {});
    assert.deepStrictEqual(faviconPatch(hosts, "a", "https://other.org/", null), {
      faviconUrl: null,
    });
    assert.deepStrictEqual(faviconPatch(hosts, "a", "https://other.org/again", null), {});
  });
});
