/**
 * `vision_marks` and `native_screenshot` return a picture the calling model reads, so they register
 * as image tools: the PNG becomes an image block and stays out of the structured result. Calls
 * still run through the McpToolAccess handlers in `./handlers.ts`.
 */
import { NativeWindowRef } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Adds the PNG as an image block; calls run through the McpToolAccess handlers in handlers.ts.
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import { advertisedJsonSchema } from "../../mcp/advertisedJsonSchema.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { BrowserToolFailure } from "../browser/agents/errors.ts";
import { NativeHost } from "../native/NativeHost.ts";
import { NativeFailure } from "../native/results.ts";
import { redactErrorMessage, sharedSecretRegistry } from "../secrets/redact.ts";
import { ScreenshotResult, VisionMarksResult } from "./results.ts";
import { Vision } from "./VisionService.ts";
import { VisionScopeParam, sharedVision, visionDependencies } from "./tools.ts";

const VisionMarksTool = sharedVision(
  Tool.make("vision_marks", {
    description:
      "Mark up a Wheelhouse tab you hold, a native window or a region of one with numbered boxes, and return the picture plus each mark's bounds and label and a `capture` number. DOM and accessibility nodes get their own boxes; canvas, video, PDF viewers and empty trees get a 24 px grid, with edge cells cut to fit. Marks expire: take them right before vision_act. A window that Wheelhouse covers is withheld.",
    parameters: Schema.Struct({ scope: VisionScopeParam }),
    success: VisionMarksResult,
    failure: NativeFailure,
    dependencies: visionDependencies,
  })
    .annotate(Tool.Title, "Vision marks")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

const NativeScreenshotTool = sharedVision(
  Tool.make("native_screenshot", {
    description:
      "Screenshot one native window and return the picture. Prefer native_snapshot (the UIA tree is cheaper and exact); use this for owner-drawn content, then vision_marks to act on it. A window that Wheelhouse covers is withheld.",
    parameters: Schema.Struct({
      window: NativeWindowRef.annotate({ description: "A ref from `native_windows`." }),
    }),
    success: ScreenshotResult,
    failure: NativeFailure,
    dependencies: visionDependencies,
  })
    .annotate(Tool.Title, "Screenshot a native window")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

export const VisionImageToolkit = Toolkit.make(VisionMarksTool, NativeScreenshotTool);
export type VisionImageToolkit = typeof VisionImageToolkit;

const TITLES: Readonly<Record<string, string>> = {
  vision_marks: "Vision marks",
  native_screenshot: "Screenshot a native window",
};

const isFailure = Schema.is(BrowserToolFailure);
const isExplained = Schema.is(Schema.Union([BrowserToolFailure, NativeFailure]));

const failureResult = Effect.fn("VisionToolkit.imageFailure")(function* <E>(cause: Cause.Cause<E>) {
  if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason))
    return yield* Effect.failCause(cause).pipe(Effect.orDie);
  const first = cause.reasons.filter(Cause.isFailReason)[0]?.error;
  const tag =
    typeof first === "object" && first !== null && "_tag" in first && typeof first._tag === "string"
      ? first._tag
      : "VisionToolError";
  const message = isExplained(first)
    ? redactErrorMessage(first.message, sharedSecretRegistry)
    : `${tag}.`;
  const code = isFailure(first) ? first.code : undefined;
  return new McpSchema.CallToolResult({
    isError: true,
    structuredContent: { error: { _tag: tag, ...(code === undefined ? {} : { code }), message } },
    content: [{ type: "text", text: `Vision call failed: ${message}` }],
  });
});

const toCallResult = (result: unknown) => {
  const { imageBase64, ...structured } = result as Record<string, unknown> & {
    imageBase64?: unknown;
  };
  return new McpSchema.CallToolResult({
    isError: false,
    structuredContent: structured,
    content: [
      { type: "text", text: JSON.stringify(structured) },
      ...(typeof imageBase64 === "string" && imageBase64 !== ""
        ? [
            {
              type: "image" as const,
              data: new Uint8Array(Buffer.from(imageBase64, "base64")),
              mimeType: "image/png" as const,
            },
          ]
        : []),
    ],
  });
};

export const registerVisionImageTools = Effect.fn("VisionToolkit.registerImageTools")(function* () {
  const server = yield* McpServer.McpServer;
  const services = yield* Effect.context<
    AgentControl | AgentIdentities | ActionPipeline | NativeHost | Vision
  >();
  const built = yield* VisionImageToolkit;
  for (const tool of [VisionMarksTool, NativeScreenshotTool] as const) {
    // oxlint-disable-next-line t3code/no-raw-mcp-registration -- The handle runs the McpToolAccess-checked toolkit.
    yield* server.addTool({
      tool: new McpSchema.Tool({
        name: tool.name,
        description: Tool.getDescription(tool),
        inputSchema: advertisedJsonSchema(tool),
        annotations: {
          title: TITLES[tool.name] ?? tool.name,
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
          return built.handle(tool.name, payload as never).pipe(
            Stream.unwrap,
            Stream.run(Sink.last()),
            Effect.flatMap(Effect.fromOption),
            Effect.provide(services),
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.map(({ result }) => toCallResult(result)),
            Effect.matchCauseEffect({ onFailure: failureResult, onSuccess: Effect.succeed }),
          );
        }),
    });
  }
});
