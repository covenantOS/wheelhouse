import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { SlpBrowserAgentContext } from "../bridge/AgentHooks.ts";
import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import { SlpBrowserAgentContextLive } from "./agentContextService.ts";

const fakeStore = Layer.succeed(SlpBrowserStore, {
  getAgentContextSettings: () =>
    Effect.succeed({
      vaultPath: null,
      keystoneMcpUrl: "https://mcp.keystonecloud.ai/mcp",
      defaultPanelProvider: null,
      defaultPanelModel: null,
    }),
} as unknown as SlpBrowserStore["Service"]);

describe("SlpBrowserAgentContextLive", () => {
  it.effect("bootstraps the Browser project under the user's home directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "slp-browser-home-" });
      const environment = DesktopEnvironment.layer({
        dirname: "/repo/apps/desktop/src",
        homeDirectory: home,
        platform: "linux",
        processArch: "x64",
        appVersion: "0.0.0",
        appPath: "/repo",
        isPackaged: true,
        resourcesPath: "/missing/resources",
        runningUnderArm64Translation: false,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: home })),
        ),
      );
      const service = SlpBrowserAgentContextLive.pipe(
        Layer.provide(Layer.mergeAll(fakeStore, environment, NodeServices.layer)),
      );

      const result = yield* SlpBrowserAgentContext.use((context) => context.bootstrap()).pipe(
        Effect.provide(service),
      );

      const projectRoot = path.join(home, "Wheelhouse", "agent");
      assert.strictEqual(result.projectRoot, projectRoot);
      assert.include(
        yield* fs.readFileString(path.join(projectRoot, ".mcp.json")),
        "mcp.keystonecloud.ai",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
