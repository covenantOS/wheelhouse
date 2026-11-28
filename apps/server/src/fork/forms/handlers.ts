import { PreviewTabId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { buildAction, jobUnavailable, tabOriginOf } from "../secrets/support.ts";
import { resolveCaller } from "../siteTools/caller.ts";
import { FormAutopilot, formFillAuditArgs } from "./FormAutopilot.ts";
import { FormsToolkit } from "./tools.ts";

const handlers = {
  form_fill: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("form_fill");
      if (caller.readOnly)
        return yield* browserToolFailure(
          "read_only_lease",
          "This client was approved for read-only access; it cannot fill forms.",
        );
      const autopilot = yield* FormAutopilot;
      const pipeline = yield* ActionPipeline;
      const control = yield* AgentControl;
      const tabId = PreviewTabId.make(input.tabId);
      const origin = yield* tabOriginOf(control, caller, input.tabId).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (origin === null)
        return yield* browserToolFailure(
          "not_lent_to_caller",
          "form_fill needs a tab you hold; ask for one with browser_request_tab first.",
        );
      const action = yield* buildAction({
        caller,
        toolName: "form_fill",
        operation: "form_fill",
        tabId,
        origin,
        risk: "input",
        args: formFillAuditArgs(input),
      });
      return yield* pipeline.run(caller, action, () =>
        autopilot.fillForm(input).pipe(Effect.mapError(jobUnavailable)),
      );
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof FormsToolkit.tools>;

export const layerTools = McpToolAccess.toLayer(FormsToolkit, handlers);
