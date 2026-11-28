// @effect-diagnostics nodeBuiltinImport:off - Builds a throwaway Arc data folder from the
// checked-in synthetic fixture; no real Arc data is read.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type {
  ArcImportCounts,
  ArcImportProgress,
  BrowserItemId,
  BrowserProfileId,
  CreateItemInput,
  CreateSpaceInput,
  CreateSplitInput,
  SpaceId,
} from "@t3tools/contracts";

import { runArcImport } from "./arcImport.ts";
import { arcInstallFromDataRoot } from "./arcPaths.ts";
import type { ArcCredentialInput, ArcImportTarget } from "./target.ts";

const fixture = (name: string): string =>
  NodeURL.fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url));

const readFixture = (name: string): string => NodeFS.readFileSync(fixture(name), "utf8");

const archiveFixture = {
  archiveItems: [
    { savedURL: "https://archived.example/one", savedTitle: "One", timeArchivedAt: 700000000 },
    { savedURL: "https://archived.example/two", savedTitle: "Two", timeArchivedAt: 700000100 },
    { savedURL: "https://archived.example/three", savedTitle: "Three", timeArchivedAt: 700000200 },
  ],
};

interface Recorded {
  profiles: Array<string>;
  spaces: Array<CreateSpaceInput>;
  items: Array<CreateItemInput>;
  splits: Array<CreateSplitInput>;
  archived: Array<BrowserItemId>;
  history: number;
  credentials: Array<ArcCredentialInput>;
  neverSave: Array<string>;
}

const makeTarget = (options: { readonly existingSpaces?: number } = {}) => {
  const recorded: Recorded = {
    profiles: [],
    spaces: [],
    items: [],
    splits: [],
    archived: [],
    history: 0,
    credentials: [],
    neverSave: [],
  };
  let nextId = 0;
  const id = (prefix: string) => `${prefix}${(nextId += 1)}` as BrowserItemId;
  const target: ArcImportTarget = {
    countSpaces: Effect.sync(() => options.existingSpaces ?? 0),
    ensureProfile: (name) =>
      Effect.sync(() => {
        recorded.profiles.push(name);
        return `profile-${recorded.profiles.length}` as BrowserProfileId;
      }),
    createSpace: (input) =>
      Effect.sync(() => {
        recorded.spaces.push(input);
        return `space-${recorded.spaces.length}` as SpaceId;
      }),
    createItem: (input) =>
      Effect.sync(() => {
        recorded.items.push(input);
        return id("item-");
      }),
    createSplit: (input) =>
      Effect.sync(() => {
        recorded.splits.push(input);
      }),
    archiveItems: (itemIds) =>
      Effect.sync(() => {
        recorded.archived.push(...itemIds);
      }),
    addHistory: (rows) =>
      Effect.sync(() => {
        recorded.history += rows.length;
      }),
    addCredentials: (rows) =>
      Effect.sync(() => {
        recorded.credentials.push(...rows);
        return rows.length;
      }),
    addNeverSaveOrigins: (origins) =>
      Effect.sync(() => {
        recorded.neverSave.push(...origins);
      }),
  };
  return { target, recorded };
};

const makeInstall = (): { readonly dataRoot: string; readonly cleanup: () => void } => {
  const dataRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "arc-install-test-"));
  NodeFS.writeFileSync(
    NodePath.join(dataRoot, "StorableSidebar.json"),
    readFixture("synthetic-StorableSidebar.json"),
  );
  NodeFS.writeFileSync(
    NodePath.join(dataRoot, "StorableArchiveItems.json"),
    JSON.stringify(archiveFixture),
  );
  for (const directory of [
    "Default",
    "Profile 1",
    "Profile 3",
    "Profile 4",
    "Profile 6",
    "Profile 7",
    "Profile 8",
  ]) {
    NodeFS.mkdirSync(NodePath.join(dataRoot, "User Data", directory), { recursive: true });
  }
  return {
    dataRoot,
    cleanup: () => NodeFS.rmSync(dataRoot, { recursive: true, force: true }),
  };
};

const run = (input: {
  readonly dataRoot: string;
  readonly target: ArcImportTarget;
  readonly includeTodayTabs?: boolean;
  readonly requireEmptyStore?: boolean;
  readonly progress?: (progress: ArcImportProgress) => void;
}) =>
  runArcImport({
    install: arcInstallFromDataRoot(NodePath.join, input.dataRoot),
    options: {
      includeTodayTabs: input.includeTodayTabs ?? true,
      includeCookies: false,
      includePasswords: false,
      ...(input.requireEmptyStore === undefined
        ? {}
        : { requireEmptyStore: input.requireEmptyStore }),
    },
    target: input.target,
    ...(input.progress === undefined ? {} : { progress: input.progress }),
  });

describe("runArcImport", () => {
  it.effect("imports the synthetic Arc install with the counts Arc shows", () => {
    const install = makeInstall();
    const { target, recorded } = makeTarget();
    return Effect.gen(function* () {
      const result = yield* run({ dataRoot: install.dataRoot, target });
      const expected: ArcImportCounts = {
        profiles: 7,
        spaces: 7,
        favorites: 26,
        pinned: 26,
        folders: 11,
        todayTabs: 9,
        passwords: 0,
        cookies: 0,
        archived: 3,
        history: 0,
      };
      expect(result.imported).toEqual(expected);
      expect(result.warnings).toEqual([{ code: "unsupported-item", count: 1 }]);
      expect(recorded.profiles).toEqual([
        "Arc",
        "Arc Profile 1",
        "Arc Profile 3",
        "Arc Profile 4",
        "Arc Profile 6",
        "Arc Profile 7",
        "Arc Profile 8",
      ]);
      expect(recorded.spaces.map((space) => space.name)).toEqual([
        "Personal",
        "Work",
        "Research",
        "Design",
        "Finance",
        "Reading",
        "Archive Test",
      ]);
      expect(recorded.spaces[0]?.icon).toBe("\u{1F3E1}");
      expect(recorded.spaces[0]?.color).toBe("#336699");
      expect(recorded.spaces[1]?.icon).toBe("briefcase");
      expect(recorded.spaces[1]?.color).toBeNull();
      expect(recorded.spaces.map((space) => space.profileId)).toEqual([
        "profile-1",
        "profile-1",
        "profile-2",
        "profile-4",
        "profile-5",
        "profile-6",
        "profile-7",
      ]);
      const byKind = recorded.items.reduce<Record<string, number>>((counts, item) => {
        counts[item.kind] = (counts[item.kind] ?? 0) + 1;
        return counts;
      }, {});
      expect({ total: recorded.items.length, byKind }).toEqual({
        total: 76,
        byKind: { pinned: 27, folder: 11, favorite: 26, today: 12 },
      });
      expect(recorded.items.filter((item) => item.kind === "favorite")).toHaveLength(26);
      expect(recorded.items.filter((item) => item.kind === "folder")).toHaveLength(11);
      expect(recorded.items.filter((item) => item.kind === "today")).toHaveLength(9 + 3);
      expect(recorded.splits).toHaveLength(2);
      expect(recorded.archived).toHaveLength(3);
      install.cleanup();
    }).pipe(Effect.provide(NodeServices.layer));
  });

  it.effect("keeps folder nesting and pinned order", () => {
    const install = makeInstall();
    const { target, recorded } = makeTarget();
    return Effect.gen(function* () {
      yield* run({ dataRoot: install.dataRoot, target });
      const personal = recorded.items.filter((item) => item.spaceId === "space-1");
      const folder = personal.find((item) => item.kind === "folder");
      expect(folder?.customTitle).toBe("Projects");
      const nested = personal.filter((item) => item.parentId !== undefined);
      expect(nested.map((item) => item.customTitle ?? item.url)).toEqual([
        "https://nested.example/S1",
        "Pull Requests",
      ]);
      const topLevel = personal.filter(
        (item) => item.parentId === undefined && item.kind === "pinned",
      );
      expect(topLevel.map((item) => item.customTitle ?? item.url)).toEqual([
        "https://pinned.example/S1/1",
        "https://pinned.example/S1/2",
        "https://pinned.example/S1/3",
        "https://pinned.example/S1/4",
        "https://pinned.example/S1/5",
        "https://orphan.example/",
      ]);
      install.cleanup();
    }).pipe(Effect.provide(NodeServices.layer));
  });

  it.effect("refuses a store that already has spaces", () => {
    const install = makeInstall();
    const { target } = makeTarget({ existingSpaces: 2 });
    return Effect.gen(function* () {
      const error = yield* run({
        dataRoot: install.dataRoot,
        target,
        requireEmptyStore: true,
      }).pipe(Effect.flip);
      expect(error._tag === "ArcImportError" ? error.reason : error._tag).toBe("store-not-empty");
      install.cleanup();
    }).pipe(Effect.provide(NodeServices.layer));
  });

  it.effect("reports every stage in order", () => {
    const install = makeInstall();
    const { target } = makeTarget();
    const stages: Array<string> = [];
    return Effect.gen(function* () {
      yield* run({
        dataRoot: install.dataRoot,
        target,
        progress: (progress) => {
          if (stages.at(-1) !== progress.stage) stages.push(progress.stage);
        },
      });
      expect(stages).toEqual([
        "reading-sidebar",
        "creating-profiles",
        "creating-spaces",
        "creating-items",
        "done",
      ]);
      install.cleanup();
    }).pipe(Effect.provide(NodeServices.layer));
  });

  it.effect("skips today tabs when the option is off", () => {
    const install = makeInstall();
    const { target, recorded } = makeTarget();
    return Effect.gen(function* () {
      const result = yield* run({ dataRoot: install.dataRoot, target, includeTodayTabs: false });
      expect(result.imported.todayTabs).toBe(0);
      expect(recorded.items.filter((item) => item.kind === "today")).toHaveLength(3);
      install.cleanup();
    }).pipe(Effect.provide(NodeServices.layer));
  });
});
