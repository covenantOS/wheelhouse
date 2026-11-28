import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/process";

import {
  BROWSER_PROFILE_MAX_COUNT,
  BUILT_IN_BROWSER_PROFILES,
  type ArcImportCounts,
  type ArcImportOptions,
  type ArcImportProgress,
  type ArcImportResult,
  type ArcImportWarning,
  type BrowserItemId,
  type BrowserProfileId,
  type CreateItemInput,
  type SpaceId,
} from "@t3tools/contracts";

import { parseArcArchive, type ArcArchivedItem } from "./arcArchive.ts";
import { countArcHistory, readArcHistory } from "./arcHistory.ts";
import {
  arcProfilePath,
  findArcInstall,
  type ArcInstall,
  type ArcPathContext,
} from "./arcPaths.ts";
import { countArcPasswords, readArcPasswords } from "./arcPasswords.ts";
import {
  arcProfileDirectories,
  countFavorites,
  countFolders,
  countPinnedTopLevel,
  countTodayTabs,
  parseArcSidebar,
  spaceColor,
  type ArcNode,
  type ArcSidebar,
  type ArcTab,
} from "./arcSidebar.ts";
import { parseBitwardenExport } from "./bitwarden.ts";
import type { ArcCredentialInput, ArcImportTarget, ArcImportTargetError } from "./target.ts";
import { readWindowsPasswordKey } from "./windowsV10.ts";

export class ArcImportError extends Schema.TaggedError<ArcImportError>()("ArcImportError", {
  reason: Schema.Literals([
    "arc-not-found",
    "sidebar-unreadable",
    "store-not-empty",
    "password-key-unavailable",
    "password-file-unreadable",
    "target-failed",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "arc-not-found":
        return "Arc's data folder was not found on this machine.";
      case "sidebar-unreadable":
        return "Arc's sidebar file could not be read.";
      case "store-not-empty":
        return "This browser already has spaces, so the Arc import would duplicate them.";
      case "password-key-unavailable":
        return "Arc's saved passwords cannot be decrypted on this machine; export them from Arc instead.";
      case "password-file-unreadable":
        return "The password file could not be read.";
      case "target-failed":
        return "The browser store refused part of the Arc import.";
    }
  }
}

const HISTORY_BATCH = 1_000;
const CREDENTIAL_BATCH = 200;
const DEFAULT_HISTORY_LIMIT_PER_PROFILE = 200_000;

export interface ArcImportPlan {
  readonly sidebar: ArcSidebar;
  readonly archive: ReadonlyArray<ArcArchivedItem>;
  readonly profileDirectories: ReadonlyArray<string>;
  readonly counts: ArcImportCounts;
}

const emptyCounts = (): ArcImportCounts => ({
  profiles: 0,
  spaces: 0,
  favorites: 0,
  pinned: 0,
  folders: 0,
  todayTabs: 0,
  passwords: 0,
  cookies: 0,
  archived: 0,
  history: 0,
});

/** Reads Arc's sidebar and archive files and counts what an import would create. */
/** @public */
export const planArcImport: (input: {
  readonly install: ArcInstall;
  readonly includeTodayTabs: boolean;
  readonly includePasswords: boolean;
  readonly passwordsCsvPath?: string;
}) => Effect.Effect<
  ArcImportPlan,
  ArcImportError | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> = Effect.fn("ArcImport.plan")(function* (input: {
  readonly install: ArcInstall;
  readonly includeTodayTabs: boolean;
  readonly includePasswords: boolean;
  readonly passwordsCsvPath?: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sidebarText = yield* fileSystem
    .readFileString(input.install.sidebarPath)
    .pipe(Effect.mapError((cause) => new ArcImportError({ reason: "sidebar-unreadable", cause })));
  const sidebar = yield* Effect.try({
    try: () => parseArcSidebar(sidebarText),
    catch: (cause) => new ArcImportError({ reason: "sidebar-unreadable", cause }),
  });
  const archiveText = yield* fileSystem
    .readFileString(input.install.archivePath)
    .pipe(Effect.orElseSucceed(() => ""));
  const archive = parseArcArchive(archiveText);
  const profileDirectories = arcProfileDirectories(sidebar);
  const profilePaths = profileDirectories.map((directory) =>
    arcProfilePath((...parts) => path.join(...parts), input.install, directory),
  );
  const history = yield* countArcHistory(profilePaths);
  const passwords =
    input.includePasswords && input.passwordsCsvPath === undefined
      ? yield* countArcPasswords(profilePaths)
      : 0;
  return {
    sidebar,
    archive,
    profileDirectories,
    counts: {
      ...emptyCounts(),
      profiles: profileDirectories.length,
      spaces: sidebar.spaces.length,
      favorites: countFavorites(sidebar),
      pinned: countPinnedTopLevel(sidebar),
      folders: countFolders(sidebar),
      todayTabs: input.includeTodayTabs ? countTodayTabs(sidebar) : 0,
      passwords,
      archived: archive.length,
      history,
    },
  } satisfies ArcImportPlan;
});

const itemTitle = (tab: ArcTab): string => tab.customTitle ?? tab.title;

const linkInput = (input: {
  readonly kind: "pinned" | "today" | "favorite";
  readonly spaceId?: SpaceId;
  readonly profileId?: BrowserProfileId;
  readonly parentId?: BrowserItemId;
  readonly index: number;
  readonly url: string;
  readonly title: string;
  readonly customTitle: string | null;
}): CreateItemInput => ({
  kind: input.kind,
  ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
  ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
  ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
  url: input.url,
  title: input.title,
  ...(input.customTitle === null ? {} : { customTitle: input.customTitle }),
  index: input.index,
});

interface ItemRun {
  readonly target: ArcImportTarget;
  readonly warnings: Map<ArcImportWarning["code"], number>;
  readonly progress: (progress: ArcImportProgress) => void;
  readonly total: number;
  completed: number;
}

const warn = (run: ItemRun, code: ArcImportWarning["code"], count = 1) => {
  run.warnings.set(code, (run.warnings.get(code) ?? 0) + count);
};

const tick = (run: ItemRun) => {
  run.completed += 1;
  if (run.completed % 25 === 0 || run.completed === run.total) {
    run.progress({ stage: "creating-items", completed: run.completed, total: run.total });
  }
};

const asTargetError = (cause: unknown): ArcImportError =>
  new ArcImportError({ reason: "target-failed", cause });

const createPinnedNodes: (
  run: ItemRun,
  spaceId: SpaceId,
  nodes: ReadonlyArray<ArcNode>,
  parentId: BrowserItemId | undefined,
) => Effect.Effect<void, ArcImportError> = Effect.fn("ArcImport.createPinnedNodes")(function* (
  run: ItemRun,
  spaceId: SpaceId,
  nodes: ReadonlyArray<ArcNode>,
  parentId: BrowserItemId | undefined,
) {
  let index = 0;
  for (const node of nodes) {
    if (node.kind === "link") {
      yield* run.target.createItem(
        linkInput({
          kind: "pinned",
          spaceId,
          ...(parentId === undefined ? {} : { parentId }),
          index,
          url: node.url,
          title: node.pageTitle ?? node.title,
          customTitle: node.customTitle,
        }),
      );
      tick(run);
    } else if (node.kind === "folder") {
      const folderId = yield* run.target.createItem({
        kind: "folder",
        spaceId,
        ...(parentId === undefined ? {} : { parentId }),
        title: "",
        customTitle: node.title,
        index,
        ...(node.liveRole === null
          ? {}
          : {
              liveFolder: {
                provider: node.liveRole === "github-pull-requests" ? "github" : "bitbucket",
                query: "pull-requests",
              },
            }),
      });
      tick(run);
      if (node.liveRole !== null) {
        warn(run, "unsupported-item");
      } else {
        yield* createPinnedNodes(run, spaceId, node.children, folderId);
      }
    } else {
      const paneIds: Array<BrowserItemId> = [];
      for (const [paneIndex, pane] of node.panes.entries()) {
        paneIds.push(
          yield* run.target.createItem(
            linkInput({
              kind: "pinned",
              spaceId,
              ...(parentId === undefined ? {} : { parentId }),
              index: index + paneIndex,
              url: pane.url,
              title: pane.pageTitle ?? pane.title,
              customTitle: pane.customTitle,
            }),
          ),
        );
        tick(run);
      }
      if (paneIds.length >= 2) {
        yield* run.target.createSplit({ spaceId, paneItemIds: paneIds, layout: "row" });
      }
    }
    index += 1;
  }
}, Effect.mapError(asTargetError));

const createTodayTabs = Effect.fn("ArcImport.createTodayTabs")(function* (
  run: ItemRun,
  spaceId: SpaceId,
  tabs: ReadonlyArray<ArcTab>,
) {
  const created: Array<{ readonly id: BrowserItemId; readonly splitId: string | null }> = [];
  for (const [index, tab] of tabs.entries()) {
    const id = yield* run.target.createItem(
      linkInput({
        kind: "today",
        spaceId,
        index,
        url: tab.url,
        title: itemTitle(tab),
        customTitle: tab.customTitle,
      }),
    );
    created.push({ id, splitId: tab.splitId });
    tick(run);
  }
  const splitIds = new Set(
    created.map((entry) => entry.splitId).filter((id): id is string => id !== null),
  );
  for (const splitId of splitIds) {
    const paneItemIds = created
      .filter((entry) => entry.splitId === splitId)
      .map((entry) => entry.id);
    if (paneItemIds.length >= 2) {
      yield* run.target.createSplit({ spaceId, paneItemIds, layout: "row" });
    }
  }
}, Effect.mapError(asTargetError));

const createFavorites = Effect.fn("ArcImport.createFavorites")(function* (
  run: ItemRun,
  sidebar: ArcSidebar,
  profileIds: ReadonlyMap<string, BrowserProfileId>,
) {
  for (const [directory, tabs] of sidebar.favorites) {
    let index = 0;
    for (const tab of tabs) {
      yield* run.target.createItem(
        linkInput({
          kind: "favorite",
          profileId: profileIds.get(directory) ?? BUILT_IN_BROWSER_PROFILES[0]!.id,
          index,
          url: tab.url,
          title: itemTitle(tab),
          customTitle: tab.customTitle,
        }),
      );
      index += 1;
      tick(run);
    }
  }
}, Effect.mapError(asTargetError));

const createArchivedItems = Effect.fn("ArcImport.createArchivedItems")(function* (
  run: ItemRun,
  spaceId: SpaceId,
  archive: ReadonlyArray<ArcArchivedItem>,
) {
  const ids: Array<BrowserItemId> = [];
  for (const [index, item] of archive.entries()) {
    ids.push(
      yield* run.target.createItem(
        linkInput({
          kind: "today",
          spaceId,
          index,
          url: item.url,
          title: item.title,
          customTitle: null,
        }),
      ),
    );
    tick(run);
  }
  if (ids.length > 0) yield* run.target.archiveItems(ids);
}, Effect.mapError(asTargetError));

const profileNameFor = (directory: string): string =>
  directory === "Default" ? "Arc" : `Arc ${directory}`;

const readPasswordCsv = Effect.fn("ArcImport.readPasswordCsv")(function* (filePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const text = yield* fileSystem
    .readFileString(filePath)
    .pipe(
      Effect.mapError((cause) => new ArcImportError({ reason: "password-file-unreadable", cause })),
    );
  return yield* Effect.try({
    try: () => parseBitwardenExport(text),
    catch: (cause) => new ArcImportError({ reason: "password-file-unreadable", cause }),
  });
});

export interface ArcImportRunInput {
  readonly install: ArcInstall;
  readonly options: ArcImportOptions;
  readonly target: ArcImportTarget;
  readonly progress?: (progress: ArcImportProgress) => void;
  /** Copies one Arc profile's cookies into the T3 profile; wired to `arcCookies.ts` in main. */
  readonly importCookies?: (input: {
    readonly arcProfileDirectory: string;
    readonly profileId: BrowserProfileId;
  }) => Effect.Effect<{ readonly imported: number; readonly skipped: number }, ArcImportError>;
  readonly historyLimitPerProfile?: number;
}

/** Runs the import. Every count in the result is what the store actually accepted. */
export const runArcImport: (
  input: ArcImportRunInput,
) => Effect.Effect<
  ArcImportResult,
  ArcImportError | ArcImportTargetError | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path | Scope.Scope | ChildProcessSpawner.ChildProcessSpawner
> = Effect.fn("ArcImport.run")(function* (input: ArcImportRunInput) {
  const path = yield* Path.Path;
  const progress = input.progress ?? (() => {});
  const warnings = new Map<ArcImportWarning["code"], number>();
  const warnOnce = (code: ArcImportWarning["code"], count = 1) => {
    warnings.set(code, (warnings.get(code) ?? 0) + count);
  };

  progress({ stage: "reading-sidebar", completed: 0, total: 1 });
  const plan = yield* planArcImport({
    install: input.install,
    includeTodayTabs: input.options.includeTodayTabs,
    includePasswords: input.options.includePasswords,
    ...(input.options.passwordsCsvPath === undefined
      ? {}
      : { passwordsCsvPath: input.options.passwordsCsvPath }),
  });
  progress({ stage: "reading-sidebar", completed: 1, total: 1 });

  if (input.options.requireEmptyStore === true) {
    const spaces = yield* input.target.countSpaces;
    if (spaces > 0) return yield* new ArcImportError({ reason: "store-not-empty" });
  }

  const userProfileLimit = BROWSER_PROFILE_MAX_COUNT - BUILT_IN_BROWSER_PROFILES.length;
  const profileIds = new Map<string, BrowserProfileId>();
  progress({ stage: "creating-profiles", completed: 0, total: plan.profileDirectories.length });
  for (const [index, directory] of plan.profileDirectories.entries()) {
    if (index >= userProfileLimit) {
      warnOnce("profile-limit");
      profileIds.set(directory, BUILT_IN_BROWSER_PROFILES[0]!.id);
    } else {
      profileIds.set(directory, yield* input.target.ensureProfile(profileNameFor(directory)));
    }
    progress({
      stage: "creating-profiles",
      completed: index + 1,
      total: plan.profileDirectories.length,
    });
  }

  const spaceIds = new Map<string, SpaceId>();
  progress({ stage: "creating-spaces", completed: 0, total: plan.sidebar.spaces.length });
  for (const [index, space] of plan.sidebar.spaces.entries()) {
    const spaceId = yield* input.target.createSpace({
      name: space.name,
      icon: space.emoji ?? space.icon,
      color: spaceColor(space.windowTheme),
      profileId: profileIds.get(space.profileDirectory) ?? BUILT_IN_BROWSER_PROFILES[0]!.id,
      index,
    });
    spaceIds.set(space.id, spaceId);
    progress({
      stage: "creating-spaces",
      completed: index + 1,
      total: plan.sidebar.spaces.length,
    });
  }

  const itemTotal =
    plan.counts.pinned +
    plan.counts.folders +
    plan.counts.favorites +
    plan.counts.todayTabs +
    plan.counts.archived;
  const run: ItemRun = {
    target: input.target,
    warnings,
    progress,
    total: Math.max(itemTotal, 1),
    completed: 0,
  };

  for (const space of plan.sidebar.spaces) {
    const spaceId = spaceIds.get(space.id);
    if (spaceId === undefined) continue;
    yield* createPinnedNodes(run, spaceId, space.pinned, undefined);
    if (input.options.includeTodayTabs) {
      yield* createTodayTabs(run, spaceId, space.today);
    }
  }
  yield* createFavorites(run, plan.sidebar, profileIds);
  const firstSpaceId = spaceIds.values().next().value;
  if (firstSpaceId !== undefined && plan.archive.length > 0) {
    yield* createArchivedItems(run, firstSpaceId, plan.archive);
  }

  const profilePaths = plan.profileDirectories.map((directory) =>
    arcProfilePath((...parts) => path.join(...parts), input.install, directory),
  );
  const history = yield* readArcHistory({
    profilePaths,
    perProfileLimit: input.historyLimitPerProfile ?? DEFAULT_HISTORY_LIMIT_PER_PROFILE,
  });
  for (let offset = 0; offset < history.rows.length; offset += HISTORY_BATCH) {
    yield* input.target.addHistory(history.rows.slice(offset, offset + HISTORY_BATCH));
  }

  let cookies = 0;
  if (input.options.includeCookies && input.importCookies !== undefined) {
    progress({ stage: "importing-cookies", completed: 0, total: plan.profileDirectories.length });
    for (const [index, directory] of plan.profileDirectories.entries()) {
      const profileId = profileIds.get(directory);
      if (profileId !== undefined) {
        const result = yield* input
          .importCookies({ arcProfileDirectory: directory, profileId })
          .pipe(Effect.catch(() => Effect.void));
        if (result === undefined) {
          warnOnce("cookie-import-failed");
        } else {
          cookies += result.imported;
          if (result.skipped > 0) warnOnce("cookie-import-failed", result.skipped);
        }
      }
      progress({
        stage: "importing-cookies",
        completed: index + 1,
        total: plan.profileDirectories.length,
      });
    }
  }

  let passwords = 0;
  if (input.options.includePasswords) {
    progress({ stage: "importing-passwords", completed: 0, total: 1 });
    const credentials: Array<ArcCredentialInput> = [];
    if (input.options.passwordsCsvPath !== undefined) {
      const parsed = yield* readPasswordCsv(input.options.passwordsCsvPath);
      for (const entry of parsed) {
        credentials.push({
          origin: entry.origin,
          username: entry.username,
          password: entry.password,
          source: "csv-import",
          createdAt: null,
          lastUsedAt: null,
        });
      }
    } else {
      const key = yield* readWindowsPasswordKey(input.install.localStatePath).pipe(
        Effect.mapError(
          (cause) => new ArcImportError({ reason: "password-key-unavailable", cause }),
        ),
      );
      const read = yield* readArcPasswords({ profilePaths, key });
      if (read.undecryptable > 0) warnOnce("password-decrypt-failed", read.undecryptable);
      for (const credential of read.credentials) {
        credentials.push({
          origin: credential.origin,
          username: credential.username,
          password: credential.password,
          source: "arc-import",
          createdAt: credential.createdAt,
          lastUsedAt: credential.lastUsedAt,
        });
      }
      if (read.neverSaveOrigins.length > 0) {
        yield* input.target.addNeverSaveOrigins(read.neverSaveOrigins);
      }
    }
    for (let offset = 0; offset < credentials.length; offset += CREDENTIAL_BATCH) {
      passwords += yield* input.target.addCredentials(
        credentials.slice(offset, offset + CREDENTIAL_BATCH),
      );
    }
    progress({ stage: "importing-passwords", completed: 1, total: 1 });
  }

  progress({ stage: "done", completed: 1, total: 1 });

  const imported: ArcImportCounts = {
    profiles: profileIds.size,
    spaces: spaceIds.size,
    favorites: plan.counts.favorites,
    pinned: plan.counts.pinned,
    folders: plan.counts.folders,
    todayTabs: input.options.includeTodayTabs ? plan.counts.todayTabs : 0,
    passwords,
    cookies,
    archived: plan.archive.length,
    history: history.rows.length,
  };
  return {
    imported,
    warnings: [...warnings.entries()].map(([code, count]) => ({ code, count })),
  } satisfies ArcImportResult;
});

/** Detection for the wizard: where Arc is, what a dry run would import, and whether a CSV is needed. */
/** @public */
export const detectArcInstall = Effect.fn("ArcImport.detect")(function* (input: {
  readonly context: ArcPathContext;
  readonly includeTodayTabs: boolean;
  readonly includePasswords: boolean;
}) {
  const install = yield* findArcInstall(input.context);
  if (install === undefined) {
    return { found: false, dataPath: null, counts: null, passwordsNeedCsv: false };
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const localState = yield* fileSystem
    .readFileString(install.localStatePath)
    .pipe(Effect.orElseSucceed(() => ""));
  const needsCsv = localState.includes("app_bound_encrypted_key");
  const plan = yield* planArcImport({
    install,
    includeTodayTabs: input.includeTodayTabs,
    includePasswords: input.includePasswords && !needsCsv,
  }).pipe(Effect.orElseSucceed(() => undefined));
  return {
    found: true,
    dataPath: install.dataRoot,
    counts: plan?.counts ?? null,
    passwordsNeedCsv: needsCsv,
  };
});
