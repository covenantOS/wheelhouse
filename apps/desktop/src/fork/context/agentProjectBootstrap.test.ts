import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { bootstrapAgentProject } from "./agentProjectBootstrap.ts";

const settings = {
  vaultPath: "/home/user/vaults/Obsidian",
  keystoneMcpUrl: "https://mcp.keystonecloud.ai/mcp",
  defaultPanelProvider: null,
  defaultPanelModel: null,
} as const;

interface ProjectContext {
  readonly projectRoot: string;
  readonly read: (relative: string) => Effect.Effect<string, PlatformError.PlatformError>;
}

const withProject = (
  run: (
    context: ProjectContext,
  ) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projectRoot = yield* fs.makeTempDirectoryScoped({ prefix: "slp-browser-agent-project-" });
    yield* run({
      projectRoot,
      read: (relative) => fs.readFileString(path.join(projectRoot, relative)),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("bootstrapAgentProject", () => {
  it.effect("writes the project files an agent reads on its first turn", () =>
    withProject(({ projectRoot, read }) =>
      Effect.gen(function* () {
        const result = yield* bootstrapAgentProject({ settings, projectRoot });

        assert.strictEqual(result.projectRoot, projectRoot);
        assert.deepStrictEqual(result.writtenFiles.toSorted(), [
          ".claude/settings.json",
          ".mcp.json",
          "AGENTS.md",
          "CLAUDE.md",
        ]);
        const agents = yield* read("AGENTS.md");
        for (const needle of [
          "tabId",
          "preview_snapshot",
          "preview_act",
          "browser_request_tab",
          "browser_return_tab",
          "browser_handoff",
          "delegate_task",
          "@/home/user/vaults/Obsidian/AGENTS.md",
          "Read /home/user/vaults/Obsidian/AGENTS.md",
        ]) {
          assert.include(agents, needle);
        }
        assert.strictEqual(yield* read("CLAUDE.md"), "@AGENTS.md\n");
      }),
    ),
  );

  it.effect("registers Keystone as an HTTP MCP server and lets project servers load", () =>
    withProject(({ projectRoot, read }) =>
      Effect.gen(function* () {
        yield* bootstrapAgentProject({ settings, projectRoot });

        const mcp = JSON.parse(yield* read(".mcp.json")) as {
          mcpServers: Record<string, { type?: string; url?: string }>;
        };
        assert.deepStrictEqual(mcp.mcpServers.keystone, {
          type: "http",
          url: "https://mcp.keystonecloud.ai/mcp",
        });
        const claude = JSON.parse(yield* read(".claude/settings.json")) as {
          enableAllProjectMcpServers?: boolean;
        };
        assert.strictEqual(claude.enableAllProjectMcpServers, true);
      }),
    ),
  );

  it.effect("keeps the servers the user added to .mcp.json by hand", () =>
    withProject(({ projectRoot, read }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.writeFileString(
          path.join(projectRoot, ".mcp.json"),
          `${JSON.stringify({ mcpServers: { other: { command: "other-mcp" } } })}\n`,
        );

        yield* bootstrapAgentProject({ settings, projectRoot });

        const mcp = JSON.parse(yield* read(".mcp.json")) as {
          mcpServers: Record<string, { url?: string; command?: string }>;
        };
        assert.deepStrictEqual(mcp.mcpServers.other, { command: "other-mcp" });
        assert.strictEqual(mcp.mcpServers.keystone?.url, "https://mcp.keystonecloud.ai/mcp");
      }),
    ),
  );

  it.effect(
    "leaves the vault include out when no vault path is set, and writes Windows paths with forward slashes",
    () =>
      withProject(({ projectRoot, read }) =>
        Effect.gen(function* () {
          yield* bootstrapAgentProject({ settings: { ...settings, vaultPath: null }, projectRoot });
          assert.notInclude(yield* read("AGENTS.md"), "@/home/user/vaults");
          assert.notInclude(yield* read("AGENTS.md"), "## Vault");

          yield* bootstrapAgentProject({
            settings: { ...settings, vaultPath: "C:\\Users\\demo\\Obsidian\\" },
            projectRoot,
          });
          assert.include(yield* read("AGENTS.md"), "@C:/Users/demo/Obsidian/AGENTS.md");
        }),
      ),
  );

  it.effect("writes no credential into the project files", () =>
    withProject(({ projectRoot, read }) =>
      Effect.gen(function* () {
        yield* bootstrapAgentProject({
          settings: {
            ...settings,
            keystoneMcpUrl: "https://user:secret@mcp.keystonecloud.ai/mcp?token=abc123",
          },
          projectRoot,
        });
        const mcp = yield* read(".mcp.json");
        assert.include(mcp, "https://mcp.keystonecloud.ai/mcp");
        for (const leak of ["secret", "abc123", "token"]) assert.notInclude(mcp, leak);
      }),
    ),
  );

  it.effect("leaves files alone when their content did not change", () =>
    withProject(({ projectRoot }) =>
      Effect.gen(function* () {
        yield* bootstrapAgentProject({ settings, projectRoot });
        const second = yield* bootstrapAgentProject({ settings, projectRoot });
        assert.deepStrictEqual(second.writtenFiles, []);
      }),
    ),
  );
});
