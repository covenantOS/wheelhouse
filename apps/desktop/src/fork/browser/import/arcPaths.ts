import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * Where Arc keeps its data. Windows installs Arc as the MSIX package
 * `TheBrowserCompany.Arc_<publisher hash>`, so the package folder name varies per machine and
 * has to be discovered rather than assumed.
 */
export interface ArcInstall {
  /** Arc's data folder: the one holding `StorableSidebar.json`. */
  readonly dataRoot: string;
  readonly sidebarPath: string;
  readonly archivePath: string;
  /** Chromium's user data folder, holding `Local State` and one folder per profile. */
  readonly userDataPath: string;
  readonly localStatePath: string;
}

/** Only `join` is needed, so tests can pass `node:path` and main passes Effect's `Path`. */
export type ArcPathJoin = (...parts: ReadonlyArray<string>) => string;

export interface ArcPathContext {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly localAppData: string | undefined;
}

const ARC_PACKAGE_PREFIX = "TheBrowserCompany.Arc_";

export const arcInstallFromDataRoot = (join: ArcPathJoin, dataRoot: string): ArcInstall => {
  const userDataPath = join(dataRoot, "User Data");
  return {
    dataRoot,
    sidebarPath: join(dataRoot, "StorableSidebar.json"),
    archivePath: join(dataRoot, "StorableArchiveItems.json"),
    userDataPath,
    localStatePath: join(userDataPath, "Local State"),
  };
};

/** Candidate data folders in priority order, before any of them is checked for existence. */
/** @public */
export const arcDataRootCandidates = (
  join: ArcPathJoin,
  context: ArcPathContext,
  packageDirectories: ReadonlyArray<string> = [],
): ReadonlyArray<string> => {
  if (context.platform === "win32") {
    const localAppData = context.localAppData;
    if (localAppData === undefined) return [];
    const packages = join(localAppData, "Packages");
    return [
      ...packageDirectories
        .filter((name) => name.startsWith(ARC_PACKAGE_PREFIX))
        .map((name) => join(packages, name, "LocalCache", "Local", "Arc")),
      // A non-MSIX Arc build keeps the same layout under its own folder.
      join(localAppData, "Arc"),
    ];
  }
  if (context.platform === "darwin") {
    return [join(context.home, "Library", "Application Support", "Arc")];
  }
  return [];
};

export const findArcInstall = Effect.fn("ArcImport.findArcInstall")(function* (
  context: ArcPathContext,
) {
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const packages =
    context.platform === "win32" && context.localAppData !== undefined
      ? yield* fileSystem
          .readDirectory(path.join(context.localAppData, "Packages"))
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))
      : [];
  for (const candidate of arcDataRootCandidates(
    (...parts) => path.join(...parts),
    context,
    packages,
  )) {
    const install = arcInstallFromDataRoot(
      (...parts) => path.join(...parts),
      path.resolve(candidate),
    );
    if (yield* fileSystem.exists(install.sidebarPath)) return install;
  }
  return undefined;
});

/** Arc's Chromium profile folder for a sidebar profile directory, such as `Profile 1`. */
export const arcProfilePath = (join: ArcPathJoin, install: ArcInstall, directory: string): string =>
  join(install.userDataPath, directory);

/** @public */
export const arcLoginDataPath = (join: ArcPathJoin, profilePath: string): string =>
  join(profilePath, "Login Data");

/** @public */
export const arcHistoryPath = (join: ArcPathJoin, profilePath: string): string =>
  join(profilePath, "History");

/** @public */
export const arcCookiesPath = (join: ArcPathJoin, profilePath: string): string =>
  join(profilePath, "Network", "Cookies");
