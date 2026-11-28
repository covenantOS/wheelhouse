import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { SlpBrowserAgentContext, SlpBrowserUnavailable } from "../bridge/AgentHooks.ts";
import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import { bootstrapAgentProject } from "./agentProjectBootstrap.ts";
import { resolveAgentProjectRoot } from "./agentProjectPaths.ts";

/**
 * Provides the bridge's `bootstrapAgentProject`: it reads the saved Agent context settings from
 * the browser store and writes the "Browser" project root under the user's home directory.
 */
export const SlpBrowserAgentContextLive = Layer.effect(
  SlpBrowserAgentContext,
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projectRoot = resolveAgentProjectRoot({
      homeDirectory: environment.homeDirectory,
      joinPath: path.join,
    });

    return SlpBrowserAgentContext.of({
      bootstrap: Effect.fn("SlpBrowserAgentContext.bootstrap")(
        function* () {
          const settings = yield* store.getAgentContextSettings();
          return yield* bootstrapAgentProject({ settings, projectRoot }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          );
        },
        Effect.mapError(() => new SlpBrowserUnavailable({ feature: "bootstrapAgentProject" })),
      ),
    });
  }),
);
