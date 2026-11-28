import {
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  PreviewAutomationActInputs,
  type PreviewAutomationOperation,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../../mcp/PreviewAutomationBroker.ts";
import { claimPreviewRecording } from "../../../mcp/toolkits/preview/handlers.ts";
import { type AgentCaller, AgentControl, callerThreadId } from "../agents/AgentControl.ts";
import { BrowserToolFailure, browserToolFailure } from "../agents/errors.ts";
import { resolveCaller } from "./caller.ts";
import { PageActionGate } from "./pageActions.ts";
import { BrowserSnapshotToolkit, BrowserToolkitTools } from "./tools.ts";
import { untrustedPageResult, untrustedPageStatus, untrustedPageValue } from "./untrustedOutput.ts";
import {
  redactSensitiveJson,
  redactSensitiveText,
  sharedSecretRegistry,
} from "../../secrets/redact.ts";

const REFUSED_CODES = new Set<string>(["stopped_by_user", "no_grant"]);

const isBrowserToolFailure = Schema.is(BrowserToolFailure);

const auditedRefusal = <A, E, R>(
  caller: AgentCaller,
  toolName: string,
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.tapError((failure) =>
      isBrowserToolFailure(failure) && REFUSED_CODES.has(failure.code)
        ? AgentControl.use((control) => control.auditRefusal(caller, toolName, failure))
        : Effect.void,
    ),
  );

const READ_ONLY_OPERATIONS = new Set<PreviewAutomationOperation>([
  "status",
  "snapshot",
  "waitFor",
  "evaluateReadOnly",
]);

const refuseReadOnlyClient = (
  caller: AgentCaller,
  toolName: string,
  operation: PreviewAutomationOperation,
) =>
  caller.readOnly && !READ_ONLY_OPERATIONS.has(operation)
    ? Effect.gen(function* () {
        const failure = browserToolFailure(
          "read_only_lease",
          "This client was approved for read-only access; it can read tabs, not drive them.",
        );
        const control = yield* AgentControl;
        yield* control.auditRefusal(caller, toolName, failure);
        return yield* failure;
      })
    : Effect.void;

const runOnTab = Effect.fn("BrowserToolkit.runOnTab")(function* <A>(
  toolName: string,
  operation: PreviewAutomationOperation,
  tabId: PreviewTabId | undefined,
  input: unknown,
  timeoutMs?: number,
) {
  const { caller, scope } = yield* resolveCaller(toolName);
  yield* refuseReadOnlyClient(caller, toolName, operation);
  const gate = yield* PageActionGate;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  return yield* gate.run({
    caller,
    scope,
    toolName,
    operation,
    tabId,
    input: (typeof input === "object" && input !== null ? input : {}) as Readonly<
      Record<string, unknown>
    >,
    execute: (authorized) =>
      broker
        .invoke<A>({
          scope,
          operation,
          input,
          ...(authorized.tabId === undefined ? {} : { tabId: authorized.tabId }),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        })
        .pipe(Effect.mapError(withholdSensitiveError)),
  });
});

/** A page error whose text carries a secret shape becomes a plain failure without that text. */
export const withholdSensitiveError = <E>(error: E): E | BrowserToolFailure => {
  const message =
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
      ? error.message
      : "";
  return redactSensitiveText(message, sharedSecretRegistry) === message
    ? error
    : browserToolFailure(
        "invalid_request",
        "The page operation failed with a message that held sensitive data; it was withheld.",
      );
};

/**
 * An action's result as the tool returns it: executors that report nothing (hover, scroll, drag)
 * answer `{}`, and a typed field's value is redacted and marked as page text.
 */
const actResult = (result: unknown): object =>
  typeof result === "object" && result !== null
    ? untrustedPageResult(redactSensitiveJson(result, sharedSecretRegistry) as object)
    : {};

const decodeActInput = Record.map(PreviewAutomationActInputs, (schema) =>
  Schema.decodeUnknownEffect(schema),
);

const handlers = {
  browser_tabs: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("browser_tabs");
      const control = yield* AgentControl;
      return yield* auditedRefusal(caller, "browser_tabs", control.tabs(caller, input ?? {}));
    }),
  ),
  browser_request_tab: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("browser_request_tab");
      const control = yield* AgentControl;
      return yield* auditedRefusal(
        caller,
        "browser_request_tab",
        control.requestTab(caller, input),
      );
    }),
  ),
  browser_return_tab: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("browser_return_tab");
      const control = yield* AgentControl;
      return { returned: yield* control.returnTab(caller, input.tabId) };
    }),
  ),
  browser_handoff: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("browser_handoff");
      const control = yield* AgentControl;
      return yield* auditedRefusal(caller, "browser_handoff", control.handoff(caller, input));
    }),
  ),
  browser_open: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("browser_open");
      const control = yield* AgentControl;
      const profileId = yield* auditedRefusal(
        caller,
        "browser_open",
        control.profileForSpace(caller, input.space),
      );
      const status = yield* runOnTab<PreviewAutomationStatus>("browser_open", "open", undefined, {
        url: input.url,
        profileId,
        open: false,
        show: false,
        reuseExistingTab: false,
      });
      return untrustedPageStatus(status);
    }),
  ),
  browser_status: McpToolAccess.reads((input) =>
    runOnTab<PreviewAutomationStatus>("browser_status", "status", input?.tabId, {}).pipe(
      Effect.map(untrustedPageStatus),
    ),
  ),
  browser_act: McpToolAccess.reads(({ action, ...input }) =>
    decodeActInput[action](input).pipe(
      Effect.mapError((cause) => browserToolFailure("invalid_request", cause.message)),
      Effect.flatMap((decoded) => {
        if (action === "upload" && "paths" in decoded && decoded.paths.length > 0)
          return Effect.fail(
            browserToolFailure(
              "invalid_request",
              "Uploading files from the user's machine is off for browser tools. Pass paths: [] to cancel the picker.",
            ),
          );
        const { tabId, ...operationInput } = decoded as typeof decoded & {
          readonly tabId?: PreviewTabId;
        };
        return runOnTab<object>(
          "browser_act",
          action,
          tabId,
          operationInput,
          "timeoutMs" in decoded ? decoded.timeoutMs : undefined,
        ).pipe(Effect.map(actResult));
      }),
    ),
  ),
  browser_evaluate: McpToolAccess.reads(({ tabId, ...input }) =>
    runOnTab<unknown>("browser_evaluate", "evaluateReadOnly", tabId, input).pipe(
      Effect.map((value) => ({
        value: untrustedPageValue(redactSensitiveJson(value ?? null, sharedSecretRegistry)),
      })),
    ),
  ),
  browser_script_write: McpToolAccess.reads(({ tabId, ...input }) =>
    runOnTab<unknown>("browser_script_write", "evaluate", tabId, input).pipe(
      Effect.map((value) => ({
        value: untrustedPageValue(redactSensitiveJson(value ?? null, sharedSecretRegistry)),
      })),
    ),
  ),
  browser_wait_for: McpToolAccess.reads(({ tabId, ...input }) =>
    runOnTab<object>("browser_wait_for", "waitFor", tabId, input, input.timeoutMs).pipe(
      Effect.as({}),
    ),
  ),
  browser_navigate: McpToolAccess.reads(({ tabId, ...input }) =>
    runOnTab<PreviewAutomationStatus>(
      "browser_navigate",
      "navigate",
      tabId,
      input,
      input.timeoutMs,
    ).pipe(Effect.map(untrustedPageStatus)),
  ),
  browser_dialog: McpToolAccess.reads(({ tabId, ...input }) =>
    runOnTab<PreviewAutomationStatus>("browser_dialog", "dialog", tabId, input).pipe(
      Effect.map(untrustedPageStatus),
    ),
  ),
  browser_close: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const control = yield* AgentControl;
      const activity = yield* control.activity;
      if (
        input?.tabId !== undefined &&
        activity.leases.some((lease) => lease.tabId === input.tabId)
      )
        return yield* browserToolFailure(
          "invalid_request",
          "This tab belongs to the user. Give it back with browser_return_tab.",
        );
      yield* runOnTab<unknown>("browser_close", "close", input?.tabId, {});
      return { closed: true };
    }),
  ),
  browser_recording_start: McpToolAccess.reads((input) =>
    runOnTab<PreviewAutomationRecordingStatus>(
      "browser_recording_start",
      "recordingStart",
      input?.tabId,
      {},
    ),
  ),
  browser_recording_stop: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller } = yield* resolveCaller("browser_recording_stop");
      const response = yield* runOnTab<unknown>(
        "browser_recording_stop",
        "recordingStop",
        input?.tabId,
        { transferToEnvironment: true },
        PREVIEW_RECORDING_STOP_TIMEOUT_MS,
      );
      return yield* claimPreviewRecording(callerThreadId(caller.principal), response);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BrowserToolkitTools.tools>;

export const layerTools = McpToolAccess.toLayer(BrowserToolkitTools, handlers);

const readOnTab = Effect.fn("BrowserToolkit.readOnTab")(function* <A>(
  toolName: string,
  tabId: PreviewTabId | undefined,
  input: unknown,
) {
  const { caller, scope } = yield* resolveCaller(toolName);
  const control = yield* AgentControl;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  return yield* control.guard(caller, { toolName, operation: "snapshot", tabId }, (authorized) =>
    broker
      .invoke<A>({
        scope,
        operation: "snapshot",
        input,
        ...(authorized.tabId === undefined ? {} : { tabId: authorized.tabId }),
      })
      .pipe(Effect.mapError(withholdSensitiveError)),
  );
});

export const layerSnapshot = McpToolAccess.toLayer(BrowserSnapshotToolkit, {
  browser_snapshot: McpToolAccess.reads((input) => {
    const { tabId, includeImage } = input ?? {};
    return readOnTab<PreviewAutomationSnapshot | PreviewAutomationSnapshotMetadata>(
      "browser_snapshot",
      tabId,
      includeImage === true ? {} : { pixelsRequired: false },
    );
  }),
});
