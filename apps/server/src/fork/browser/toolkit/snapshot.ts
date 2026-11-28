import { OrchestratorMcpFailure, PreviewAutomationError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Adds the screenshot as an image block; calls go through the McpToolAccess handlers built in handlers.ts.
import { McpSchema, McpServer, Tool } from "effect/ai";

import { advertisedJsonSchema } from "../../../mcp/advertisedJsonSchema.ts";
import {
  redactErrorMessage,
  redactPageSnapshot,
  sharedSecretRegistry,
} from "../../secrets/redact.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentControl } from "../agents/AgentControl.ts";
import { AgentIdentities } from "../agents/identities.ts";
import { BrowserToolFailure } from "../agents/errors.ts";
import { BrowserSnapshotTool, BrowserSnapshotToolkit } from "./tools.ts";
import { untrustedPageSnapshot } from "./untrustedOutput.ts";

const MAX_VISIBLE_TEXT_CHARS = 8_000;
const MAX_TREE_CHARS = 10_000;
const MAX_ELEMENTS = 200;
const MAX_LOG_ENTRIES = 40;

const isExplained = Schema.is(
  Schema.Union([BrowserToolFailure, PreviewAutomationError, OrchestratorMcpFailure]),
);

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max)}…`);

export const boundSnapshot = (snapshot: Record<string, unknown>) => {
  const omitted: string[] = [];
  const bounded: Record<string, unknown> = { ...snapshot };
  delete bounded["screenshot"];
  delete bounded["fullScreenshot"];
  if (
    typeof bounded["visibleText"] === "string" &&
    bounded["visibleText"].length > MAX_VISIBLE_TEXT_CHARS
  ) {
    bounded["visibleText"] = cut(bounded["visibleText"], MAX_VISIBLE_TEXT_CHARS);
    omitted.push("page text past 8000 characters");
  }
  const tree = JSON.stringify(bounded["accessibilityTree"] ?? null);
  if (tree.length > MAX_TREE_CHARS) {
    bounded["accessibilityTree"] = cut(tree, MAX_TREE_CHARS);
    omitted.push("accessibility tree past 10000 characters");
  }
  for (const [key, max] of [
    ["interactiveElements", MAX_ELEMENTS],
    ["consoleEntries", MAX_LOG_ENTRIES],
    ["networkEntries", MAX_LOG_ENTRIES],
    ["actionTimeline", MAX_LOG_ENTRIES],
  ] as const) {
    const list = bounded[key];
    if (Array.isArray(list) && list.length > max) {
      bounded[key] = key === "interactiveElements" ? list.slice(0, max) : list.slice(-max);
      omitted.push(`${list.length - max} ${key}`);
    }
  }
  const screenshot = snapshot["screenshot"] as { width?: number; height?: number } | undefined;
  if (screenshot !== undefined)
    bounded["screenshot"] = { width: screenshot.width ?? 0, height: screenshot.height ?? 0 };
  if (omitted.length > 0) bounded["omitted"] = omitted;
  return untrustedPageSnapshot(redactPageSnapshot(bounded, sharedSecretRegistry));
};

const isBrowserToolFailure = Schema.is(BrowserToolFailure);

const failureResult = Effect.fn("BrowserToolkit.snapshotFailure")(function* <E>(
  cause: Cause.Cause<E>,
) {
  if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason))
    return yield* Effect.failCause(cause).pipe(Effect.orDie);
  const first = cause.reasons.filter(Cause.isFailReason)[0]?.error;
  const tag =
    typeof first === "object" && first !== null && "_tag" in first && typeof first._tag === "string"
      ? first._tag
      : "BrowserSnapshotError";
  const message = isExplained(first)
    ? redactErrorMessage(first.message, sharedSecretRegistry)
    : `${tag}.`;
  const code = isBrowserToolFailure(first) ? first.code : undefined;
  return new McpSchema.CallToolResult({
    isError: true,
    structuredContent: { error: { _tag: tag, ...(code === undefined ? {} : { code }), message } },
    content: [{ type: "text", text: `Browser snapshot failed: ${message}` }],
  });
});

export const registerBrowserSnapshot = Effect.fn("BrowserToolkit.registerSnapshot")(function* () {
  const server = yield* McpServer.McpServer;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const control = yield* AgentControl;
  const identities = yield* AgentIdentities;
  const built = yield* BrowserSnapshotToolkit;
  const tool = BrowserSnapshotTool;
  // oxlint-disable-next-line t3code/no-raw-mcp-registration -- The handle below runs the McpToolAccess-checked toolkit.
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        title: "Read a browser page",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        const input = (payload ?? {}) as { readonly includeImage?: boolean | null };
        return built.handle("browser_snapshot", payload as never).pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(PreviewAutomationBroker.PreviewAutomationBroker, broker),
          Effect.provideService(AgentControl, control),
          Effect.provideService(AgentIdentities, identities),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.map(({ result }) => {
            const snapshot = result as unknown as Record<string, unknown>;
            const screenshot = snapshot["screenshot"] as
              | { readonly data?: string; readonly mimeType?: string }
              | undefined;
            const bounded = boundSnapshot(snapshot);
            const image =
              input.includeImage === true && typeof screenshot?.data === "string"
                ? Option.some(screenshot.data)
                : Option.none<string>();
            return new McpSchema.CallToolResult({
              isError: false,
              structuredContent: bounded,
              content: [
                { type: "text", text: JSON.stringify(bounded) },
                ...Option.match(image, {
                  onNone: () => [],
                  onSome: (data) => [
                    {
                      type: "image" as const,
                      data: new Uint8Array(Buffer.from(data, "base64")),
                      mimeType: "image/png" as const,
                    },
                  ],
                }),
              ],
            });
          }),
          Effect.matchCauseEffect({ onFailure: failureResult, onSuccess: Effect.succeed }),
        );
      }),
  });
});
