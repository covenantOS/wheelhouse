import { describe, expect, it } from "vite-plus/test";

import { parseArcArchive } from "./arcArchive.ts";

describe("parseArcArchive", () => {
  it("reads a flat alternating id and object array", () => {
    const text = JSON.stringify([
      "A-1",
      { id: "A-1", data: { tab: { savedURL: "https://one.example/", savedTitle: "One" } } },
      "A-2",
      { id: "A-2", data: { tab: { savedURL: "https://two.example/", savedTitle: "Two" } } },
    ]);
    expect(parseArcArchive(text)).toEqual([
      { url: "https://one.example/", title: "One", archivedAt: null },
      { url: "https://two.example/", title: "Two", archivedAt: null },
    ]);
  });

  it("reads an object holding an array of items under any key", () => {
    const text = JSON.stringify({
      archiveItems: [
        { savedURL: "https://one.example/", savedTitle: "One", timeArchivedAt: 700000000 },
        { url: "https://two.example/", title: "Two" },
      ],
    });
    expect(parseArcArchive(text)).toEqual([
      { url: "https://one.example/", title: "One", archivedAt: 1_678_307_200_000 },
      { url: "https://two.example/", title: "Two", archivedAt: null },
    ]);
  });

  it("drops duplicates, non-web URLs and unreadable files", () => {
    const text = JSON.stringify([
      { savedURL: "https://one.example/", savedTitle: "One" },
      { savedURL: "https://one.example/", savedTitle: "One" },
      { savedURL: "chrome://settings", savedTitle: "Settings" },
      { savedURL: "", savedTitle: "Empty" },
    ]);
    expect(parseArcArchive(text)).toHaveLength(1);
    expect(parseArcArchive("not json")).toEqual([]);
  });
});
