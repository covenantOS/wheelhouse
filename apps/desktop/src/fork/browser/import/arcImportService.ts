import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";

import {
  BrowserProfileId,
  BrowserProfileName,
  BUILT_IN_BROWSER_PROFILES,
  type ArcImportOptions,
  type ArcImportProgress,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { DesktopEnvironment } from "../../../app/DesktopEnvironment.ts";
import { ElectronSafeStorage } from "../../../electron/ElectronSafeStorage.ts";
import * as BrowserSession from "../../../preview/BrowserSession.ts";
import { DesktopClientSettings } from "../../../settings/DesktopClientSettings.ts";
import { SlpBrowserArcImport, SlpBrowserUnavailable } from "../../bridge/AgentHooks.ts";
import { SlpBrowserStore } from "../store/BrowserStore.ts";
import { importArcProfileCookies } from "./arcCookies.ts";
import { ArcImportError, detectArcInstall, runArcImport } from "./arcImport.ts";
import { findArcInstall, type ArcPathContext } from "./arcPaths.ts";
import { ArcImportTargetError, type ArcImportTarget } from "./target.ts";

/** Shell guests open their partitions under this environment id (`apps/web/src/fork/browser/tabHost.ts`). */
const SHELL_ENVIRONMENT_ID = "slp-browser";

const isArcImportError = Schema.is(ArcImportError);
const decodeProfileId = Schema.decodeUnknownEffect(BrowserProfileId);
const decodeProfileName = Schema.decodeUnknownEffect(BrowserProfileName);

const profileIdFor = (name: string) =>
  `arc-${name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")}`.slice(0, 48);

const refused = (operation: string) => (cause: unknown) =>
  new ArcImportTargetError({ operation, cause });

const importFailed = (cause: unknown) =>
  new SlpBrowserUnavailable({
    feature: "importArc",
    errorCode: "browser_unavailable",
    detail: isArcImportError(cause)
      ? cause.message
      : "The Arc import stopped before it finished. Nothing after the last step was written.",
  });

/**
 * Arc detection and import against this machine's browser store. Profiles become persistent T3
 * browser profiles (one cookie jar each), favorites land in their profile's grid, passwords are
 * encrypted with the OS keychain before they reach the store.
 */
export const SlpBrowserArcImportLive = Layer.effect(
  SlpBrowserArcImport,
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const clientSettings = yield* DesktopClientSettings;
    const safeStorage = yield* ElectronSafeStorage;
    const environment = yield* DesktopEnvironment;
    const platform = yield* HostProcess.Platform;
    const hostEnvironment = yield* HostProcess.Environment;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const browserSession = yield* BrowserSession.BrowserSession;

    const context: ArcPathContext = {
      platform,
      home: environment.homeDirectory,
      localAppData: hostEnvironment.LOCALAPPDATA,
    };

    const provide = <A, E>(
      effect: Effect.Effect<
        A,
        E,
        | FileSystem.FileSystem
        | Path.Path
        | ChildProcessSpawner.ChildProcessSpawner
        | BrowserSession.BrowserSession
      >,
    ) =>
      effect.pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(BrowserSession.BrowserSession, browserSession),
      );

    const ensureProfile = Effect.fn("ArcImport.ensureProfile")(
      function* (name: string) {
        const id = yield* decodeProfileId(profileIdFor(name));
        const current = yield* clientSettings.get;
        const existing = Option.isSome(current) ? (current.value.browserProfiles ?? []) : [];
        const builtIn = BUILT_IN_BROWSER_PROFILES.some((profile) => profile.id === id);
        if (!builtIn && !existing.some((profile) => profile.id === id) && Option.isSome(current)) {
          yield* clientSettings.set({
            ...current.value,
            browserProfiles: [
              ...existing,
              { id, name: yield* decodeProfileName(name.slice(0, 48)), kind: "persistent" },
            ],
          });
        }
        return id;
      },
      Effect.mapError(refused("ensureProfile")),
    );

    const target: ArcImportTarget = {
      countSpaces: store.listSpaces().pipe(
        Effect.map((spaces) => spaces.length),
        Effect.mapError(refused("countSpaces")),
      ),
      ensureProfile,
      createSpace: (input) =>
        store.createSpace(input).pipe(
          Effect.map((space) => space.id),
          Effect.mapError(refused("createSpace")),
        ),
      createItem: (input) =>
        store.createItem(input).pipe(
          Effect.map((item) => item.id),
          Effect.mapError(refused("createItem")),
        ),
      createSplit: (input) =>
        store.createSplit(input).pipe(Effect.asVoid, Effect.mapError(refused("createSplit"))),
      archiveItems: (itemIds) =>
        store.archiveItems(itemIds).pipe(Effect.mapError(refused("archiveItems"))),
      addHistory: (rows) =>
        Effect.forEach(
          rows,
          (row) =>
            store.recordVisit({
              url: row.url,
              title: row.title,
              transition: row.transition,
              visitedAt: DateTime.formatIso(DateTime.makeUnsafe(row.visitedAt)),
            }),
          { discard: true },
        ).pipe(Effect.mapError(refused("addHistory"))),
      addCredentials: Effect.fn("ArcImport.addCredentials")(
        function* (rows) {
          let stored = 0;
          for (const row of rows) {
            if (store.credentialExistsFor(row.origin, row.username)) continue;
            const secret = yield* safeStorage.encryptString(row.password);
            yield* store.upsertCredential({
              origin: row.origin,
              username: row.username,
              secret,
              source: row.source,
            });
            stored += 1;
          }
          return stored;
        },
        Effect.mapError(refused("addCredentials")),
      ),
      addNeverSaveOrigins: (origins) =>
        Effect.forEach(origins, (origin) => store.addNeverSaveOrigin(origin), {
          discard: true,
        }).pipe(Effect.mapError(refused("addNeverSaveOrigins"))),
    };

    return SlpBrowserArcImport.of({
      detect: Effect.fn("SlpBrowserArcImport.detect")(
        function* () {
          return yield* provide(
            detectArcInstall({ context, includeTodayTabs: true, includePasswords: true }),
          );
        },
        Effect.mapError(() => new SlpBrowserUnavailable({ feature: "detectArc" })),
      ),
      run: Effect.fn("SlpBrowserArcImport.run")(function* (
        options: ArcImportOptions,
        onProgress: (progress: ArcImportProgress) => void,
      ) {
        const install = yield* provide(findArcInstall(context));
        if (install === undefined) {
          return yield* new ArcImportError({ reason: "arc-not-found" });
        }
        return yield* provide(
          runArcImport({
            install,
            options,
            target,
            progress: onProgress,
            importCookies: ({ arcProfileDirectory, profileId }) =>
              provide(
                importArcProfileCookies({
                  install,
                  arcProfileDirectory,
                  environmentId: SHELL_ENVIRONMENT_ID,
                  profileId,
                }).pipe(Effect.scoped),
              ).pipe(
                Effect.mapError((cause) => new ArcImportError({ reason: "target-failed", cause })),
              ),
          }).pipe(Effect.scoped),
        );
      }, Effect.mapError(importFailed)),
    });
  }),
);
