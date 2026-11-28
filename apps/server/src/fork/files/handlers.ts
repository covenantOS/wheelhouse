import { PreviewTabId, type FileKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { browserToolFailure } from "../browser/agents/errors.ts";
import { redactSensitiveText, sharedSecretRegistry } from "../secrets/redact.ts";
import { buildAction, tabOriginOf } from "../secrets/support.ts";
import { resolveCaller } from "../siteTools/caller.ts";
import { fileActionRisk } from "./risk.ts";
import { Files, FilesFailure } from "./FilesService.ts";
import { FilesToolkit } from "./tools.ts";

const asToolFailure = (error: FilesFailure) =>
  browserToolFailure(
    error.code === "not-allowed" ? "invalid_request" : "browser_unavailable",
    error.message,
  );

const PAGE_TEXT = "(document.body ? document.body.innerText : '').slice(0, 200000)";

const handlers = {
  files_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("files_list");
      const files = yield* Files;
      const pipeline = yield* ActionPipeline;
      const action = yield* buildAction({
        caller,
        toolName: "files_list",
        operation: "files_list",
        tabId: null,
        origin: null,
        risk: "read",
        args: { area: input.area ?? "slp", client: input.client ?? null, kind: input.kind ?? null },
      });
      return yield* pipeline.run(caller, action, () =>
        files.list(input).pipe(Effect.mapError(asToolFailure)),
      );
    }),
  ),
  files_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("files_read");
      const files = yield* Files;
      const pipeline = yield* ActionPipeline;
      const action = yield* buildAction({
        caller,
        toolName: "files_read",
        operation: "files_read",
        tabId: null,
        origin: null,
        risk: "read",
        args: { file: input.path.split(/[\\/]/).pop() ?? "" },
      });
      return yield* pipeline.run(caller, action, () =>
        files.read(input.path).pipe(Effect.mapError(asToolFailure)),
      );
    }),
  ),
  files_save: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("files_save");
      if (caller.readOnly)
        return yield* browserToolFailure("read_only_lease", "This client cannot download files.");
      const files = yield* Files;
      const pipeline = yield* ActionPipeline;
      const control = yield* AgentControl;
      const origin = yield* tabOriginOf(control, caller, input.tabId).pipe(
        Effect.orElseSucceed(() => null),
      );
      const action = yield* buildAction({
        caller,
        toolName: "files_save",
        operation: "files_save",
        tabId: PreviewTabId.make(input.tabId),
        origin,
        ...fileActionRisk({ _tag: "save" }),
        args: { host: new URL(input.url).host },
      });
      return yield* pipeline.run(caller, action, () =>
        files
          .save({
            tabId: input.tabId,
            url: input.url,
            client: input.client ?? null,
            project: input.project ?? null,
            kind: (input.kind ?? null) as FileKind | null,
          })
          .pipe(Effect.mapError(asToolFailure)),
      );
    }),
  ),
  files_upload: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("files_upload");
      if (caller.readOnly)
        return yield* browserToolFailure("read_only_lease", "This client cannot upload files.");
      const files = yield* Files;
      const pipeline = yield* ActionPipeline;
      const control = yield* AgentControl;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const origin = yield* tabOriginOf(control, caller, input.tabId).pipe(
        Effect.orElseSucceed(() => null),
      );
      const tabId = PreviewTabId.make(input.tabId);
      const action = yield* buildAction({
        caller,
        toolName: "files_upload",
        operation: "files_upload",
        tabId,
        origin,
        ...fileActionRisk({ _tag: "upload" }),
        args: { count: input.paths.length },
      });
      return yield* pipeline.run(caller, action, () =>
        Effect.gen(function* () {
          const real = yield* Effect.forEach(input.paths, (path) =>
            files.allow(path).pipe(Effect.mapError(asToolFailure)),
          );
          yield* broker
            .invoke({
              scope,
              operation: "upload",
              input: { locator: `aria-ref=${input.inputRef}`, paths: real },
              tabId,
              timeoutMs: 20_000,
            })
            .pipe(
              Effect.mapError(() =>
                browserToolFailure("browser_unavailable", "The page did not accept the files."),
              ),
            );
          return { uploaded: real.length };
        }),
      );
    }),
  ),
  files_to_drive: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("files_to_drive");
      if (caller.readOnly)
        return yield* browserToolFailure("read_only_lease", "This client cannot upload files.");
      const files = yield* Files;
      const pipeline = yield* ActionPipeline;
      const action = yield* buildAction({
        caller,
        toolName: "files_to_drive",
        operation: "files_to_drive",
        tabId: null,
        origin: null,
        ...fileActionRisk({
          _tag: "toDrive",
          client: input.client ?? null,
          folderId: input.folderId ?? null,
        }),
        args: {
          client: input.client ?? null,
          shared: input.client !== undefined || input.folderId !== undefined,
        },
      });
      return yield* pipeline.run(caller, action, () =>
        files
          .toDrive({ path: input.path, client: input.client ?? null, folderId: input.folderId })
          .pipe(Effect.mapError(asToolFailure)),
      );
    }),
  ),
  read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller("read");
      const files = yield* Files;
      const pipeline = yield* ActionPipeline;
      const control = yield* AgentControl;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const tabTarget = input._tag === "Tab" ? input.tabId : null;
      const origin =
        tabTarget === null
          ? null
          : yield* tabOriginOf(control, caller, tabTarget).pipe(Effect.orElseSucceed(() => null));
      const action = yield* buildAction({
        caller,
        toolName: "read",
        operation: `read.${input._tag.toLowerCase()}`,
        tabId: tabTarget === null ? null : PreviewTabId.make(tabTarget),
        origin,
        risk: "read",
        args: { target: input._tag },
      });
      return yield* pipeline.run(caller, action, () => {
        switch (input._tag) {
          case "File":
            return files.read(input.path).pipe(Effect.mapError(asToolFailure));
          case "Url":
            return files.readUrl(input.url).pipe(Effect.mapError(asToolFailure));
          case "Drive":
            return files.readDrive(input.fileId).pipe(Effect.mapError(asToolFailure));
          case "Tab":
            return broker
              .invoke<unknown>({
                scope,
                operation: "evaluate",
                input: { expression: PAGE_TEXT, awaitPromise: false },
                tabId: input.tabId,
                timeoutMs: 15_000,
              })
              .pipe(
                Effect.map((value) => ({
                  _tag: "Text" as const,
                  text: redactSensitiveText(String(value ?? ""), sharedSecretRegistry),
                  pages: null,
                })),
                Effect.mapError(() =>
                  browserToolFailure("browser_unavailable", "Could not read that tab."),
                ),
              );
          default:
            return Effect.fail(
              browserToolFailure("invalid_request", "Attachments are not readable yet."),
            );
        }
      });
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof FilesToolkit.tools>;

export const layerTools = McpToolAccess.toLayer(FilesToolkit, handlers);
