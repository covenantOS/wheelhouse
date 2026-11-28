import type { AgentContextSettings, AgentProjectBootstrapResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { renderAgentProjectFiles } from "./agentProjectFiles.ts";

const writeIfChanged = Effect.fn("AgentProjectBootstrap.writeIfChanged")(function* (
  filePath: string,
  content: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const current = yield* fs.readFileString(filePath).pipe(Effect.option);
  if (Option.isSome(current) && current.value === content) return false;
  yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* fs.writeFileString(filePath, content);
  return true;
});

/**
 * Creates the project root and writes AGENTS.md, CLAUDE.md, `.mcp.json` and
 * `.claude/settings.json`. A file is written only when its content changed, so a launch does not
 * churn timestamps. Returns the project root and the files this run wrote.
 */
export const bootstrapAgentProject = Effect.fn("AgentProjectBootstrap.bootstrap")(
  function* (input: { readonly settings: AgentContextSettings; readonly projectRoot: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(input.projectRoot, { recursive: true });

    const existingMcpJson = yield* fs
      .readFileString(path.join(input.projectRoot, ".mcp.json"))
      .pipe(Effect.option);
    const files = renderAgentProjectFiles({
      vaultPath: input.settings.vaultPath,
      keystoneMcpUrl: input.settings.keystoneMcpUrl,
      defaultPanelProvider: input.settings.defaultPanelProvider,
      defaultPanelModel: input.settings.defaultPanelModel,
      existingMcpJson: Option.getOrNull(existingMcpJson),
    });

    const writtenFiles: string[] = [];
    for (const file of files) {
      const changed = yield* writeIfChanged(path.join(input.projectRoot, file.path), file.content);
      if (changed) writtenFiles.push(file.path);
    }
    return { projectRoot: input.projectRoot, writtenFiles } satisfies AgentProjectBootstrapResult;
  },
);
