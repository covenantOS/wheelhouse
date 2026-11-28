import type { ServerSettingsPatch } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { AREA_DATABASE_DIRECTORY } from "../areaDatabase.ts";
import {
  buildPlan,
  type AdoptItem,
  type AdoptPlan,
  type NotCopied,
  type ReentryEntry,
} from "./plan.ts";

const STORE_FILE = "adopt-t3.json";
const SOURCE_FILE_NAME = "settings.json";

export class AdoptError extends Schema.TaggedError<AdoptError, { readonly brand: unique symbol }>()(
  "AdoptError",
  {
    reason: Schema.Literals(["no-source", "unreadable-source", "bad-source-path", "write-failed"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface LinkSuggestion {
  readonly origin: string | null;
  readonly running: boolean;
  readonly serverVersion: string | null;
}

export type SourceStatus =
  | { readonly found: true; readonly path: string; readonly link: LinkSuggestion }
  | { readonly found: false; readonly searched: ReadonlyArray<string> };

export interface AdoptStatus {
  readonly source: SourceStatus;
  readonly adoptedAt: string | null;
  readonly dismissedAt: string | null;
  readonly firstRunPending: boolean;
  readonly reentry: ReadonlyArray<ReentryEntry>;
  readonly notCopied: ReadonlyArray<NotCopied>;
}

export interface AdoptPreview {
  readonly sourcePath: string;
  readonly items: ReadonlyArray<AdoptItem>;
  readonly reentry: ReadonlyArray<ReentryEntry>;
  readonly notCopied: ReadonlyArray<NotCopied>;
  readonly notes: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<string>;
}

export interface AdoptResult extends AdoptPreview {
  readonly written: ReadonlyArray<string>;
  readonly skippedConflicts: ReadonlyArray<string>;
  readonly adoptedAt: string;
}

export interface AdoptInput {
  readonly sourcePath?: string | undefined;
  readonly overwrite?: ReadonlyArray<string> | undefined;
}

interface StoredAdoption {
  readonly version: 1;
  readonly sourcePath: string | null;
  readonly adoptedAt: string | null;
  readonly dismissedAt: string | null;
  readonly records: Readonly<Record<string, string>>;
  readonly reentry: ReadonlyArray<ReentryEntry>;
  readonly notCopied: ReadonlyArray<NotCopied>;
}

const EMPTY_STORED: StoredAdoption = {
  version: 1,
  sourcePath: null,
  adoptedAt: null,
  dismissedAt: null,
  records: {},
  reentry: [],
  notCopied: [],
};

export class AdoptT3 extends Context.Service<
  AdoptT3,
  {
    readonly status: Effect.Effect<AdoptStatus>;
    readonly preview: (input: AdoptInput) => Effect.Effect<AdoptPreview, AdoptError>;
    readonly apply: (input: AdoptInput) => Effect.Effect<AdoptResult, AdoptError>;
    readonly dismiss: Effect.Effect<void>;
  }
>()("t3/fork/adopt/AdoptT3") {}

const parseSettings = Schema.decodeUnknownEffect(fromLenientJson(Schema.Unknown));

const candidateSourcePaths = (home: string, join: (...parts: string[]) => string) => [
  join(home, ".t3", "userdata", SOURCE_FILE_NAME),
];

const processAlive = (pid: unknown): boolean => {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettingsService;
  const home = yield* HostProcess.HomeDirectory;
  const storePath = path.join(config.stateDir, AREA_DATABASE_DIRECTORY, STORE_FILE);
  const ownSettingsPath = path.resolve(config.settingsPath);

  const readStore = fs.readFileString(storePath).pipe(
    Effect.flatMap(parseSettings),
    Effect.map((raw): StoredAdoption => {
      const value = raw as Partial<StoredAdoption> | null;
      if (value === null || typeof value !== "object" || value.version !== 1) return EMPTY_STORED;
      return { ...EMPTY_STORED, ...value };
    }),
    Effect.orElseSucceed(() => EMPTY_STORED),
  );

  const writeStore = (next: StoredAdoption) =>
    writeFileStringAtomically({
      filePath: storePath,
      contents: `${JSON.stringify(next, null, 2)}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new AdoptError({
            reason: "write-failed",
            detail: `Could not save the adoption record: ${String(cause)}`,
          }),
      ),
    );

  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));

  const findSource = Effect.gen(function* () {
    const searched = candidateSourcePaths(home, path.join).map((entry) => path.resolve(entry));
    for (const candidate of searched) {
      if (candidate !== ownSettingsPath && (yield* exists(candidate))) {
        return { found: true as const, path: candidate };
      }
    }
    return { found: false as const, searched };
  });

  const linkSuggestion = (sourcePath: string) =>
    fs.readFileString(path.join(path.dirname(sourcePath), "server-runtime.json")).pipe(
      Effect.flatMap(parseSettings),
      Effect.map((raw): LinkSuggestion => {
        const state = (raw ?? {}) as Record<string, unknown>;
        const origin = typeof state.origin === "string" ? state.origin : null;
        return {
          origin,
          running: origin !== null && processAlive(state.pid),
          serverVersion: typeof state.serverVersion === "string" ? state.serverVersion : null,
        };
      }),
      Effect.orElseSucceed((): LinkSuggestion => ({
        origin: null,
        running: false,
        serverVersion: null,
      })),
    );

  const resolveSource = Effect.fn("adopt.resolveSource")(function* (input: AdoptInput) {
    if (input.sourcePath !== undefined) {
      const resolved = path.resolve(input.sourcePath);
      if (path.basename(resolved) !== SOURCE_FILE_NAME || resolved === ownSettingsPath) {
        return yield* new AdoptError({
          reason: "bad-source-path",
          detail: "Pick the settings.json from another T3 Code data folder.",
        });
      }
      if (!(yield* exists(resolved))) {
        return yield* new AdoptError({
          reason: "no-source",
          detail: "That settings.json does not exist.",
        });
      }
      return resolved;
    }
    const found = yield* findSource;
    if (!found.found) {
      return yield* new AdoptError({
        reason: "no-source",
        detail: "No T3 Code settings were found on this machine.",
      });
    }
    return found.path;
  });

  const plan = Effect.fn("adopt.plan")(function* (
    input: AdoptInput,
    recorded: Readonly<Record<string, string>>,
  ) {
    const sourcePath = yield* resolveSource(input);
    const source = yield* fs.readFileString(sourcePath).pipe(
      Effect.flatMap(parseSettings),
      Effect.mapError(
        () =>
          new AdoptError({
            reason: "unreadable-source",
            detail: "T3 Code's settings.json could not be read.",
          }),
      ),
    );
    const current = yield* settings.getSettings.pipe(
      Effect.mapError((cause) => new AdoptError({ reason: "write-failed", detail: cause.message })),
    );
    const built = buildPlan({
      source,
      current,
      recorded,
      overwrite: new Set(input.overwrite ?? []),
    });
    return { sourcePath, built };
  });

  const summarize = (sourcePath: string, built: AdoptPlan): AdoptPreview => ({
    sourcePath,
    items: built.items,
    reentry: built.reentry,
    notCopied: built.notCopied,
    notes: built.notes,
    conflicts: built.items.filter((item) => item.status === "conflict").map((item) => item.key),
  });

  const status: Effect.Effect<AdoptStatus> = Effect.gen(function* () {
    const stored = yield* readStore;
    const found = yield* findSource;
    const source: SourceStatus = found.found
      ? { found: true, path: found.path, link: yield* linkSuggestion(found.path) }
      : found;
    return {
      source,
      adoptedAt: stored.adoptedAt,
      dismissedAt: stored.dismissedAt,
      firstRunPending: found.found && stored.adoptedAt === null && stored.dismissedAt === null,
      reentry: stored.reentry,
      notCopied: stored.notCopied,
    };
  });

  const preview = Effect.fn("adopt.preview")(function* (input: AdoptInput) {
    const stored = yield* readStore;
    const { sourcePath, built } = yield* plan(input, stored.records);
    return summarize(sourcePath, built);
  });

  const apply = Effect.fn("adopt.apply")(function* (input: AdoptInput) {
    const stored = yield* readStore;
    const { sourcePath, built } = yield* plan(input, stored.records);
    const writes = built.writes;
    const written: string[] = [];

    for (const [instanceId, instance] of Object.entries(writes.instances)) {
      yield* settings
        .updateProviderInstance({
          operation: "upsert",
          instanceId: instanceId as never,
          instance,
        })
        .pipe(
          Effect.mapError(
            (cause) => new AdoptError({ reason: "write-failed", detail: cause.message }),
          ),
        );
      written.push(`provider:${instanceId}`);
    }

    const patch: Record<string, unknown> = {};
    if (writes.favorites !== undefined) {
      patch.favorites = writes.favorites;
      written.push("favorites");
    }
    if (writes.providerModelPreferences !== undefined) {
      patch.providerModelPreferences = writes.providerModelPreferences;
      for (const key of Object.keys(writes.records)) {
        if (key.startsWith("preferences:")) written.push(key);
      }
    }
    for (const [name, value] of Object.entries(writes.selections)) {
      patch[name] = value;
      written.push(`selection:${name}`);
    }
    if (Object.keys(writes.textGenerators).length > 0) {
      patch.textGenerators = writes.textGenerators;
      for (const id of Object.keys(writes.textGenerators)) written.push(`generator:${id}`);
    }
    if (Object.keys(patch).length > 0) {
      yield* settings
        .updateSettings(patch as ServerSettingsPatch)
        .pipe(
          Effect.mapError(
            (cause) => new AdoptError({ reason: "write-failed", detail: cause.message }),
          ),
        );
    }

    const adoptedAt = DateTime.formatIso(yield* DateTime.now);
    const skippedConflicts = built.items
      .filter((item) => item.status === "conflict")
      .map((item) => item.key);
    yield* writeStore({
      version: 1,
      sourcePath,
      adoptedAt,
      dismissedAt: null,
      records: { ...stored.records, ...writes.records },
      reentry: built.reentry,
      notCopied: built.notCopied,
    });
    return { ...summarize(sourcePath, built), written, skippedConflicts, adoptedAt };
  });

  const dismiss = Effect.gen(function* () {
    const stored = yield* readStore;
    yield* writeStore({ ...stored, dismissedAt: DateTime.formatIso(yield* DateTime.now) });
  }).pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.asVoid,
  );

  return { status, preview, apply, dismiss } satisfies AdoptT3["Service"];
});

export const layer = Layer.effect(AdoptT3, make);
