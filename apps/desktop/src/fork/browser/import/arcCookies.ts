import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/process";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { writeCookies } from "../../../preview/BrowserImport/BrowserImport.ts";
import { readChromiumCookies } from "../../../preview/BrowserImport/ChromiumCookies.ts";
import * as BrowserSession from "../../../preview/BrowserSession.ts";
import { resolvePartitionScope } from "../../../ipc/methods/preview.ts";
import { arcCookiesPath, arcProfilePath, type ArcInstall } from "./arcPaths.ts";

export interface ArcCookieImport {
  readonly imported: number;
  readonly skipped: number;
}

/**
 * Copies one Arc profile's cookies into the T3 browser profile that space tabs use, so the
 * imported spaces open already signed in. Reuses T3's Chromium reader and writer; only the
 * source path differs from the built-in Arc source, which has no Windows entry yet.
 */
export const importArcProfileCookies = Effect.fn("ArcImport.importArcProfileCookies")(
  function* (input: {
    readonly install: ArcInstall;
    readonly arcProfileDirectory: string;
    readonly environmentId: string;
    readonly profileId: string;
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const browserSession = yield* BrowserSession.BrowserSession;
    const platform = yield* HostProcess.Platform;
    const join = (...parts: ReadonlyArray<string>) => path.join(...parts);
    const profilePath = arcProfilePath(join, input.install, input.arcProfileDirectory);
    const cookieDatabasePath = arcCookiesPath(join, profilePath);
    if (!(yield* fileSystem.exists(cookieDatabasePath))) {
      return { imported: 0, skipped: 0 } satisfies ArcCookieImport;
    }
    const read = yield* readChromiumCookies({
      cookieDatabasePath,
      keychainService: undefined,
      keychainAccount: undefined,
      linuxSecretApplication: undefined,
      windowsLocalStatePath: input.install.localStatePath,
      platform,
    }).pipe(Effect.scoped);
    const { scope, persistent, namespace } = resolvePartitionScope(
      input.environmentId,
      input.profileId,
    );
    const session = yield* browserSession.getSession(scope, persistent, namespace);
    const written = yield* writeCookies(session, read);
    return { imported: written.imported, skipped: written.skipped } satisfies ArcCookieImport;
  },
);

export type ArcCookieServices =
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope
  | ChildProcessSpawner.ChildProcessSpawner
  | BrowserSession.BrowserSession;
