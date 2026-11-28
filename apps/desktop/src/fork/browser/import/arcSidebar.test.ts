// @effect-diagnostics nodeBuiltinImport:off - Reads the checked-in fixture from disk.
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import {
  arcProfileDirectories,
  countFavorites,
  countFolders,
  countPinnedTopLevel,
  countTodayTabs,
  parseArcSidebar,
  spaceColor,
  type ArcFolder,
  type ArcNode,
  type ArcSplit,
} from "./arcSidebar.ts";

const fixture = (name: string): string =>
  NodeFS.readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

const links = (nodes: ReadonlyArray<ArcNode>) =>
  nodes.filter((node) => node.kind === "link").map((node) => node.url);

const folders = (nodes: ReadonlyArray<ArcNode>): ReadonlyArray<ArcFolder> =>
  nodes.flatMap((node) => (node.kind === "folder" ? [node, ...folders(node.children)] : []));

const splits = (nodes: ReadonlyArray<ArcNode>): ReadonlyArray<ArcSplit> =>
  nodes.flatMap((node) =>
    node.kind === "split" ? [node] : node.kind === "folder" ? splits(node.children) : [],
  );

describe("Ardia's StorableSidebar.json fixture", () => {
  const sidebar = parseArcSidebar(fixture("ardia-StorableSidebar.json"));

  it("reads every space with its profile and icon", () => {
    expect(sidebar.spaces.map((space) => space.name)).toEqual(["Home", "Work"]);
    expect(sidebar.spaces.map((space) => space.profileDirectory)).toEqual(["Default", "Default"]);
    expect(sidebar.spaces[0]?.emoji).toBe("\u{1F3E1}");
    expect(sidebar.spaces[1]?.icon).toBe("briefcase");
    expect(arcProfileDirectories(sidebar)).toEqual(["Default"]);
  });

  it("keeps pinned tabs, folders and splits in Arc's order", () => {
    const home = sidebar.spaces[0];
    expect(home?.pinned.map((node) => node.kind)).toEqual([
      "link",
      "split",
      "folder",
      "link",
      "link",
    ]);
    expect(home?.pinned.map((node) => (node.kind === "link" ? node.title : node.title))).toEqual([
      "Mail",
      "Docs pair",
      "Projects",
      "Cal",
      "Pinned, missing from childrenIds",
    ]);
    const cal = home?.pinned[3];
    expect(cal?.kind === "link" ? cal.pageTitle : null).toBe("Calendar");
    expect(links(home?.pinned ?? [])).toEqual([
      "https://mail.example/",
      "https://calendar.example/",
      "https://orphan.example/",
    ]);
  });

  it("turns pinned split views into splits with every pane", () => {
    const home = sidebar.spaces[0];
    const [docsPair] = splits(home?.pinned ?? []);
    expect(docsPair?.panes.map((pane) => pane.url)).toEqual([
      "https://docs.example/a",
      "https://mail.example/",
    ]);
    const projects = folders(home?.pinned ?? []).find((folder) => folder.title === "Projects");
    expect(projects?.children.map((node) => node.kind)).toEqual(["link", "split"]);
    const [inner] = splits(projects?.children ?? []);
    expect(inner?.panes.map((pane) => pane.url)).toEqual([
      "https://spec.example/",
      "https://figma.example/",
    ]);
  });

  it("reads today tabs, marks split panes and leaves archived tabs out", () => {
    const home = sidebar.spaces[0];
    expect(home?.today.map((tab) => tab.url)).toEqual([
      "https://news.example/",
      "https://one.example/",
      "https://two.example/",
      "https://three.example/",
    ]);
    expect(home?.today.map((tab) => tab.splitId)).toEqual([null, "H-USV", "H-USV", "H-USV"]);
    expect(home?.today.some((tab) => tab.url === "https://archived.example/")).toBe(false);
  });

  it("reads every pinned container, including the one Arc replaced", () => {
    const work = sidebar.spaces[1];
    expect(work?.pinned.map((node) => node.title)).toEqual(["Board", "", "Wiki"]);
    const [workSplit] = splits(work?.pinned ?? []);
    expect(workSplit?.panes).toHaveLength(4);
  });

  it("keeps every pane of a favorite split as its own tile", () => {
    const favorites = sidebar.favorites.get("Default") ?? [];
    expect(favorites.map((tab) => tab.url)).toEqual([
      "https://music.example/",
      "https://chat.example/",
      "https://video.example/",
    ]);
    expect(favorites.every((tab) => tab.splitId === null)).toBe(true);
  });

  it("counts what the import reports", () => {
    expect({
      spaces: sidebar.spaces.length,
      profiles: arcProfileDirectories(sidebar).length,
      favorites: countFavorites(sidebar),
      pinned: countPinnedTopLevel(sidebar),
      folders: countFolders(sidebar),
      todayTabs: countTodayTabs(sidebar),
    }).toEqual({
      spaces: 2,
      profiles: 1,
      favorites: 3,
      pinned: 8,
      folders: 1,
      todayTabs: 4,
    });
  });
});

describe("synthetic StorableSidebar.json fixture", () => {
  const sidebar = parseArcSidebar(fixture("synthetic-StorableSidebar.json"));

  it("matches the counts measured in Arc on Windows", () => {
    expect({
      spaces: sidebar.spaces.length,
      profiles: arcProfileDirectories(sidebar).length,
      favorites: countFavorites(sidebar),
      pinned: countPinnedTopLevel(sidebar),
      folders: countFolders(sidebar),
      todayTabs: countTodayTabs(sidebar),
    }).toEqual({
      spaces: 7,
      profiles: 7,
      favorites: 26,
      pinned: 26,
      folders: 11,
      todayTabs: 9,
    });
  });

  it("splits favorites across four profiles", () => {
    expect([...sidebar.favorites.keys()].sort()).toEqual([
      "Default",
      "Profile 1",
      "Profile 3",
      "Profile 4",
    ]);
    expect([...sidebar.favorites.values()].map((tabs) => tabs.length)).toEqual([5, 9, 3, 9]);
  });

  it("keeps one live folder and reads its role", () => {
    const live = sidebar.spaces
      .flatMap((space) => folders(space.pinned))
      .filter((folder) => folder.liveRole !== null);
    expect(live.map((folder) => folder.liveRole)).toEqual(["github-pull-requests"]);
    expect(live[0]?.children).toEqual([]);
  });

  it("reads space icons and window themes", () => {
    expect(sidebar.spaces.map((space) => space.emoji)).toEqual([
      "\u{1F3E1}",
      null,
      "\u{1F52C}",
      null,
      "\u{1F4B0}",
      null,
      "\u{1F5C3}",
    ]);
    expect(sidebar.spaces.map((space) => space.icon)).toEqual([
      null,
      "briefcase",
      null,
      "paintpalette",
      null,
      "book",
      null,
    ]);
    expect(sidebar.spaces.filter((space) => space.windowTheme !== undefined)).toHaveLength(2);
    expect(spaceColor(sidebar.spaces[0]?.windowTheme)).toBe("#336699");
    expect(spaceColor(sidebar.spaces[1]?.windowTheme)).toBeNull();
  });

  it("keeps a split in pinned and a split in today", () => {
    const pinnedSplits = sidebar.spaces.flatMap((space) => splits(space.pinned));
    expect(pinnedSplits).toHaveLength(1);
    expect(pinnedSplits[0]?.panes).toHaveLength(2);
    const todaySplit = sidebar.spaces[0]?.today.filter((tab) => tab.splitId !== null) ?? [];
    expect(todaySplit).toHaveLength(2);
    expect(new Set(todaySplit.map((tab) => tab.splitId)).size).toBe(1);
  });

  it("keeps an orphaned pinned tab and drops an archived today tab", () => {
    const personal = sidebar.spaces[0];
    expect(
      personal?.pinned.some(
        (node) => node.kind === "link" && node.url === "https://orphan.example/",
      ),
    ).toBe(true);
    expect(personal?.today.some((tab) => tab.url.includes("archived"))).toBe(false);
  });
});

describe("parseArcSidebar", () => {
  it("rejects a file that is not an Arc sidebar", () => {
    expect(() => parseArcSidebar("{}")).toThrow(/not an Arc sidebar/);
    expect(() => parseArcSidebar("not json")).toThrow(/not valid JSON/);
  });

  it("returns nothing for a sidebar with no main container", () => {
    expect(parseArcSidebar(JSON.stringify({ sidebar: { containers: [{ global: {} }] } }))).toEqual({
      spaces: [],
      favorites: new Map(),
    });
  });
});
