import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { buildAction } from "../secrets/support.ts";
import { resolveCaller } from "../siteTools/caller.ts";
import { SitePrefs } from "./SitePrefs.ts";
import { PrefsToolkit } from "./tools.ts";

const handlers = {
  prefs_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("prefs_read");
      const prefs = yield* SitePrefs;
      const pipeline = yield* ActionPipeline;
      const action = yield* buildAction({
        caller,
        toolName: "prefs_read",
        operation: "prefs_read",
        tabId: null,
        origin: input.origin,
        risk: "read",
        args: { origin: input.origin },
      });
      return yield* pipeline.run(caller, action, () =>
        prefs.read(input.origin).pipe(
          Effect.map((rows) => ({
            origin: input.origin,
            prefs: rows.map((row) => ({
              key: row.key,
              value: row.value,
              source: row.source,
              updatedAt: row.updatedAt,
            })),
          })),
        ),
      );
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PrefsToolkit.tools>;

export const layerTools = McpToolAccess.toLayer(PrefsToolkit, handlers);
