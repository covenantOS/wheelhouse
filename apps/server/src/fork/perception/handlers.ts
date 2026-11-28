import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { resolveCaller } from "../siteTools/caller.ts";
import { Perception } from "./Perception.ts";
import { redactPageMap, redactSpaceRead } from "./redact.ts";
import { PerceptionToolkit, UNTRUSTED_NOTICE } from "./tools.ts";

const handlers = {
  page_map: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("page_map");
      const perception = yield* Perception;
      const map = yield* perception.pageMap(caller, scope, input.tabId);
      return { untrustedPageText: UNTRUSTED_NOTICE, map: redactPageMap(map) };
    }),
  ),
  space_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("space_read");
      const perception = yield* Perception;
      const result = yield* perception.spaceRead(caller, scope, input);
      return { untrustedPageText: UNTRUSTED_NOTICE, ...redactSpaceRead(result) };
    }),
  ),
  subscribe: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("subscribe");
      if (caller.readOnly)
        return yield* browserToolFailure(
          "read_only_lease",
          "This client was approved for read-only access; it cannot subscribe.",
        );
      const perception = yield* Perception;
      return yield* perception.subscribe(caller, input);
    }),
  ),
  wait_event: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("wait_event");
      const perception = yield* Perception;
      return yield* perception.waitEvent(caller, input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PerceptionToolkit.tools>;

export const layerTools = McpToolAccess.toLayer(PerceptionToolkit, handlers);
