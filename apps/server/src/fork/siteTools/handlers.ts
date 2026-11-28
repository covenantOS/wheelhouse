import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { resolveCaller } from "./caller.ts";
import { SiteTools } from "./SiteTools.ts";
import { SiteToolsToolkit } from "./tools.ts";

const handlers = {
  site_tools: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("site_tools");
      const tools = yield* SiteTools;
      return yield* tools.listFor(caller, input.origin);
    }),
  ),
  site_call: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("site_call");
      if (caller.readOnly)
        return yield* browserToolFailure(
          "read_only_lease",
          "This client was approved for read-only access; it cannot call site APIs.",
        );
      const tools = yield* SiteTools;
      return yield* tools.call(caller, scope, input);
    }),
  ),
  site_teach: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("site_teach");
      const tools = yield* SiteTools;
      yield* tools.teach(caller, input.tabId, input.enabled);
      return { enabled: input.enabled };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof SiteToolsToolkit.tools>;

export const layerTools = McpToolAccess.toLayer(SiteToolsToolkit, handlers);
