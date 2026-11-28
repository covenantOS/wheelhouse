import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";

import type { SpaceId } from "@t3tools/contracts";
import type * as Electron from "electron";

import { resolvePartitionScope } from "../../../ipc/methods/preview.ts";
import { PreviewManager } from "../../../preview/Manager.ts";
import { SlpBrowserStore } from "../store/BrowserStore.ts";

export class SlpBrowserAdblockError extends Schema.TaggedError<SlpBrowserAdblockError>()(
  "SlpBrowserAdblockError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

/**
 * Lazily builds one Ghostery engine per browser partition and keeps a per-space on/off flag
 * (default on) in sync with the store. Kept behind a small interface so tests substitute a
 * counting engine.
 */
export interface AdblockEngine {
  enableBlockingInSession(session: Electron.Session): void;
  disableBlockingInSession(session: Electron.Session): void;
}

export class SlpBrowserAdblockEngine extends Context.Service<
  SlpBrowserAdblockEngine,
  {
    readonly forPartition: (
      partition: string,
    ) => Effect.Effect<AdblockEngine, SlpBrowserAdblockError>;
  }
>()("@t3tools/desktop/fork/browser/adblock/SpaceAdBlocker/SlpBrowserAdblockEngine") {}

export const SlpBrowserAdblockEngineLive = Layer.effect(
  SlpBrowserAdblockEngine,
  Effect.sync(() => {
    const engines = new Map<string, Promise<AdblockEngine>>();
    const load = (partition: string): Promise<AdblockEngine> => {
      const existing = engines.get(partition);
      if (existing !== undefined) return existing;
      const pending = import("@ghostery/adblocker-electron").then((module) =>
        module.ElectronBlocker.fromPrebuiltAdsAndTracking(fetch),
      ) as Promise<AdblockEngine>;
      engines.set(partition, pending);
      return pending;
    };
    return SlpBrowserAdblockEngine.of({
      forPartition: Effect.fn("SlpBrowserAdblockEngine.forPartition")((partition: string) =>
        Effect.tryPromise({
          try: () => load(partition),
          catch: (cause) =>
            new SlpBrowserAdblockError({
              operation: "forPartition",
              message: `Could not build the adblock engine for ${partition}.`,
              cause,
            }),
        }),
      ),
    });
  }),
);

export class SlpBrowserAdblock extends Context.Service<
  SlpBrowserAdblock,
  {
    /** Apply the current flag for a space's partition; call when a space's guest session exists. */
    readonly applySpace: (spaceId: SpaceId) => Effect.Effect<void, SlpBrowserAdblockError>;
    readonly applyAll: () => Effect.Effect<void, SlpBrowserAdblockError>;
    /** Subscribe to per-space flag changes. Scoped so quitting ends the listener. */
    readonly start: () => Effect.Effect<void, SlpBrowserAdblockError, Scope.Scope>;
    readonly isEnabled: (spaceId: SpaceId) => Effect.Effect<boolean>;
    readonly setEnabled: (
      spaceId: SpaceId,
      enabled: boolean,
    ) => Effect.Effect<void, SlpBrowserAdblockError>;
  }
>()("@t3tools/desktop/fork/browser/adblock/SpaceAdBlocker/SlpBrowserAdblock") {}

/** Shell guests open their partitions under this environment id (`apps/web/src/fork/browser/tabHost.ts`). */
const shellPartitionScope = (profileId: string) => resolvePartitionScope("slp-browser", profileId);

export const SlpBrowserAdblockLive = Layer.effect(
  SlpBrowserAdblock,
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const manager = yield* PreviewManager;
    const engineSource = yield* SlpBrowserAdblockEngine;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    // Partitions with an engine currently attached.
    const applied = new Map<string, boolean>();
    const appliedBySpace = new Map<SpaceId, string>();

    const partitionFor = Effect.fn("SlpBrowserAdblock.partitionFor")(function* (spaceId: SpaceId) {
      const space = yield* store.getSpace(spaceId).pipe(
        Effect.mapError(
          (cause) =>
            new SlpBrowserAdblockError({
              operation: "partitionFor",
              message: `Could not load space ${spaceId}.`,
              cause,
            }),
        ),
      );
      const { scope, persistent, namespace } = shellPartitionScope(space.profileId);
      return yield* manager.getBrowserPartition(scope, persistent, namespace).pipe(
        Effect.mapError(
          (cause) =>
            new SlpBrowserAdblockError({
              operation: "partitionFor",
              message: `Could not resolve the partition for space ${spaceId}.`,
              cause,
            }),
        ),
      );
    });

    const applySpace: SlpBrowserAdblock["Service"]["applySpace"] = Effect.fn(
      "SlpBrowserAdblock.applySpace",
    )(function* (spaceId: SpaceId) {
      const partition = yield* partitionFor(spaceId);
      appliedBySpace.set(spaceId, partition);
      const enabled = yield* Effect.sync(() => store.isSpaceAdblockEnabled(spaceId));
      if (applied.get(partition) === enabled) return;
      const space = yield* store.getSpace(spaceId).pipe(
        Effect.mapError(
          (cause) =>
            new SlpBrowserAdblockError({
              operation: "applySpace",
              message: `Could not load space ${spaceId}.`,
              cause,
            }),
        ),
      );
      const { scope, persistent, namespace } = shellPartitionScope(space.profileId);
      const session = yield* manager.getBrowserSession(scope, persistent, namespace).pipe(
        Effect.mapError(
          (cause) =>
            new SlpBrowserAdblockError({
              operation: "applySpace",
              message: `Could not resolve the session for space ${spaceId}.`,
              cause,
            }),
        ),
      );
      const engine = yield* engineSource.forPartition(partition);
      if (enabled) {
        yield* Effect.sync(() => engine.enableBlockingInSession(session));
      } else {
        yield* Effect.sync(() => engine.disableBlockingInSession(session));
      }
      applied.set(partition, enabled);
    });

    const service: SlpBrowserAdblock["Service"] = {
      applySpace,
      applyAll: Effect.fn("SlpBrowserAdblock.applyAll")(function* () {
        const spaces = yield* store.listSpaces().pipe(
          Effect.mapError(
            (cause) =>
              new SlpBrowserAdblockError({
                operation: "applyAll",
                message: "Could not list spaces.",
                cause,
              }),
          ),
        );
        for (const space of spaces) {
          yield* Effect.ignore(applySpace(space.id));
        }
      }),
      start: Effect.fn("SlpBrowserAdblock.start")(function* () {
        yield* Effect.ignore(service.applyAll());
        yield* store.subscribeAdblockFlags((spaceId) => {
          runFork(Effect.ignore(applySpace(spaceId)));
        });
      }),
      isEnabled: (spaceId) => Effect.sync(() => store.isSpaceAdblockEnabled(spaceId)),
      setEnabled: Effect.fn("SlpBrowserAdblock.setEnabled")(function* (
        spaceId: SpaceId,
        enabled: boolean,
      ) {
        yield* store.setSpaceAdblockEnabled(spaceId, enabled).pipe(
          Effect.mapError(
            (cause) =>
              new SlpBrowserAdblockError({
                operation: "setEnabled",
                message: `Could not set the adblock flag for space ${spaceId}.`,
                cause,
              }),
          ),
        );
        // The flag listener applies it; apply now too so callers needn't wait a tick.
        yield* Effect.ignore(applySpace(spaceId));
      }),
    };
    return service;
  }),
);
