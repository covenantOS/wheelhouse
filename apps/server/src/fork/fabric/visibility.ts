import type { PreludeTool } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- reads the registered tool list; registers nothing
import { McpServer } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { FabricService } from "./FabricService.ts";
import type { OutsideAccess } from "./exposure.ts";

const TOOL_METHODS = new Set(["tools/list", "tools/call"]);

/**
 * One filter for `/mcp`: an outside client sees the tools its kind and
 * approval allow, fixed at its first request; a persona-bound thread sees only its persona's Wheelhouse tools.
 * A hidden tool fails as if never registered.
 */
export const layerVisibility = McpServer.visibility(
  Effect.gen(function* () {
    const service = yield* FabricService;
    const server = yield* McpServer.McpServer;
    const registered = () => server.tools.map(({ tool }) => tool.name);
    const noteOnce = () => {
      if (service.knownTools().length > 0) return;
      service.noteTools(
        server.tools.map(({ tool }) => ({
          name: tool.name,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema as PreludeTool["inputSchema"],
        })),
      );
    };
    return Effect.fnUntraced(function* ({
      method,
      target,
      sessionId,
    }: McpServer.MiddlewareOptions) {
      if (!TOOL_METHODS.has(method)) return true;
      noteOnce();
      const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
      if (Option.isNone(scope)) return true;
      const thread = scope.value.thread;
      if (thread !== undefined) return service.bindings.threadMayUseTool(thread.threadId, target);
      const client = scope.value.client;
      if (client === undefined || client.linked === true) return true;
      const access: OutsideAccess = client.access === "read-only" ? "read-only" : "full";
      const isFirstPartyTrusted =
        (client as { readonly isFirstPartyTrusted?: boolean | undefined }).isFirstPartyTrusted ===
        true;
      const snapshot = service.exposure.forOutsideSession({
        sessionId: sessionId ?? client.sessionId,
        label: client.label,
        access,
        registered: registered(),
        isFirstPartyTrusted,
        principalType: isFirstPartyTrusted ? "first-party-trusted" : "external",
      });
      return snapshot.tools.has(target) || !registered().includes(target);
    });
  }),
  { global: true },
);
