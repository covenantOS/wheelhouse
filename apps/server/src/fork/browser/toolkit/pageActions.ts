/**
 * Every page operation an agent runs on a tab, from `browser_*` or `preview_*`, goes through here.
 * Reads, including read-only scripts, keep `AgentControl.guard` alone. Clicks and key presses are
 * classified and committed in one executor step (activation.ts); a dialog answer or a page-writing
 * script is read, classified and approved first. Every write runs through `ActionPipeline.run`.
 */
import {
  OrchestratorMcpFailure,
  scriptsAllowedOn,
  type PreviewAutomationError,
  type JsonValue,
  type PreviewAutomationOperation,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../../mcp/PreviewAutomationBroker.ts";
import { ActionPipeline } from "../../actions/ActionPipeline.ts";
import { ApprovalLedger } from "../../actions/ApprovalLedger.ts";
import {
  redactSensitiveJson,
  redactSensitiveText,
  sharedSecretRegistry,
} from "../../secrets/redact.ts";
import { buildAction, tabOriginOf } from "../../secrets/support.ts";
import { SiteTools } from "../../siteTools/SiteTools.ts";
import { AgentControl, type AgentCaller, type Authorized } from "../agents/AgentControl.ts";
import { browserToolFailure, type BrowserToolFailure } from "../agents/errors.ts";
import { AgentIdentities } from "../agents/identities.ts";
import {
  isPinFailure,
  type ActivateInput,
  type ActivateResult,
  type ActivationExpectation,
  type ScriptPin,
} from "./activation.ts";
import { resolveCaller } from "./caller.ts";
import {
  classifyPageAction,
  decodeProbe,
  NO_SITE_CAPABILITY,
  originOf,
  pressedChord,
  type PageClassification,
  type PageOperation,
  type PageProbe,
  type SiteCapability,
} from "./pageCommit.ts";

const READ_OPERATIONS: ReadonlySet<PreviewAutomationOperation> = new Set([
  "status",
  "snapshot",
  "waitFor",
  "evaluateReadOnly",
]);

const PROBE_TIMEOUT_MS = 5_000;
const ACTIVATE_TIMEOUT_MS = 15_000;
const ACTIVATE_GRACE_MS = 2_000;
const SCRIPT_TIMEOUT_MS = 30_000;
/** The page read before a write is audited as the read it is, apart from the write's own row. */
const PAGE_CHECK_TOOL = "browser_snapshot";

export interface PageActionSpec<A, E, R> {
  readonly caller: AgentCaller;
  readonly scope: McpInvocationContext.McpThreadInvocationScope;
  readonly toolName: string;
  readonly operation: PreviewAutomationOperation;
  readonly tabId: PreviewTabId | undefined;
  readonly input: Readonly<Record<string, unknown>>;
  readonly execute: (authorized: Authorized) => Effect.Effect<A, E, R>;
}

export interface PageActionGateService {
  readonly run: <A, E, R>(
    spec: PageActionSpec<A, E, R>,
  ) => Effect.Effect<A, E | BrowserToolFailure | PreviewAutomationError, R>;
  /** `preview_*`: the same gate, with the caller resolved from the thread and upstream's errors. */
  readonly preview: <A, E, R>(spec: {
    readonly toolName: string;
    readonly operation: PreviewAutomationOperation;
    readonly tabId: PreviewTabId | undefined;
    readonly input: Readonly<Record<string, unknown>>;
    readonly run: Effect.Effect<A, E, R>;
  }) => Effect.Effect<
    A,
    E | OrchestratorMcpFailure | PreviewAutomationError,
    R | McpInvocationContext.McpInvocationContext
  >;
}

export class PageActionGate extends Context.Service<PageActionGate, PageActionGateService>()(
  "t3/fork/browser/toolkit/pageActions/PageActionGate",
) {}

const changedFailure = () =>
  browserToolFailure(
    "invalid_request",
    "The page changed after this was approved (a different control, recipient, text or amount), so nothing was done. Look at the page again and retry.",
  );

const asOrchestratorFailure = (failure: BrowserToolFailure) =>
  new OrchestratorMcpFailure({
    code: failure.code === "invalid_request" ? "invalid_request" : "capability_denied",
    message: failure.message,
  });

/** An executor error whose text carries a secret shape becomes a plain failure without that text. */
const withholdSensitiveError = <E>(error: E): E | BrowserToolFailure => {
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

const isBrowserToolFailure = (error: unknown): error is BrowserToolFailure =>
  typeof error === "object" &&
  error !== null &&
  (error as { readonly _tag?: unknown })._tag === "BrowserToolFailure";

const make = Effect.fn("PageActionGate.make")(function* () {
  const control = yield* AgentControl;
  const pipeline = yield* ActionPipeline;
  const identities = yield* AgentIdentities;
  const ledger = yield* ApprovalLedger;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const siteTools = yield* Effect.serviceOption(SiteTools);
  /** The broker scope of the agent whose click found each tab's page unguarded. */
  const reloadScopes = new Map<PreviewTabId, McpInvocationContext.McpThreadInvocationScope>();

  const siteCapability = (origin: string | null) =>
    origin === null || siteTools._tag === "None"
      ? Effect.succeed(NO_SITE_CAPABILITY)
      : Effect.all([siteTools.value.list(origin), siteTools.value.pageControls(origin)]).pipe(
          Effect.map(([endpoints, controls]): SiteCapability => ({
            money:
              endpoints.some((endpoint) => endpoint.risk === "money") ||
              (controls?.moneyControls.length ?? 0) > 0,
            people:
              endpoints.some((endpoint) => endpoint.risk === "people") ||
              (controls?.messageControls.length ?? 0) > 0,
            ...(controls === null
              ? {}
              : {
                  moneyControls: controls.moneyControls,
                  messageControls: controls.messageControls,
                  sendShortcuts: controls.sendShortcuts,
                }),
          })),
          Effect.orElseSucceed(() => NO_SITE_CAPABILITY),
        );

  const brokerCall = <A>(
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId | undefined,
    operation: PreviewAutomationOperation,
    input: unknown,
    timeoutMs = PROBE_TIMEOUT_MS,
  ) =>
    broker.invoke<A>({
      scope,
      operation,
      input,
      updateCurrentTab: false,
      timeoutMs,
      ...(tabId === undefined ? {} : { tabId }),
    });

  const pageStatus = (
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId | undefined,
  ) =>
    brokerCall<PreviewAutomationStatus>(scope, tabId, "status", {}).pipe(
      Effect.map((status) => ({
        url: typeof status.url === "string" ? status.url : null,
        dialog: status.dialog?.message ?? "",
      })),
      Effect.orElseSucceed(() => ({ url: null, dialog: "" })),
    );

  /** The page's address and dialog text, for a dialog answer. */
  const readDialog = Effect.fn("PageActionGate.readDialog")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId | undefined,
  ) {
    const status = yield* pageStatus(scope, tabId);
    return { url: status.url, dialog: status.dialog, probe: null as PageProbe | null };
  });

  /** The page around a script, read from the guard world: the script itself is the target. */
  const readSurface = Effect.fn("PageActionGate.readSurface")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId | undefined,
  ) {
    const read = yield* brokerCall<ActivateResult>(scope, tabId, "activate", {
      action: "inspect",
      input: {},
      site: NO_SITE_CAPABILITY,
      expect: { kind: "ordinary" },
    } satisfies ActivateInput).pipe(Effect.orElseSucceed(() => null));
    const probe = read?.status === "read" ? decodeProbe(read.probe) : null;
    if (probe !== null) return { url: probe.url, dialog: "", probe };
    const status = yield* pageStatus(scope, tabId);
    return { url: status.url, dialog: "", probe: null as PageProbe | null };
  });

  const originFor = (caller: AgentCaller, tabId: PreviewTabId | undefined) =>
    tabId === undefined
      ? Effect.succeed(null as string | null)
      : tabOriginOf(control, caller, tabId).pipe(
          Effect.map((origin) => originOf(origin)),
          Effect.orElseSucceed(() => null as string | null),
        );

  const actionFor = (
    caller: AgentCaller,
    toolName: string,
    operation: PreviewAutomationOperation,
    tabId: PreviewTabId | undefined,
    origin: string | null,
    input: Readonly<Record<string, unknown>>,
    verdict: Pick<PageClassification, "risk" | "why" | "preview">,
  ) =>
    buildAction({
      caller,
      toolName,
      operation,
      tabId: tabId ?? null,
      origin,
      risk: verdict.risk,
      reversibility:
        verdict.risk === "read" ||
        verdict.risk === "navigate" ||
        verdict.risk === "input" ||
        verdict.risk === "submit"
          ? "reversible"
          : "irreversible",
      args: redactSensitiveJson(
        { ...input, ...(verdict.why.length > 0 ? { classifiedAs: verdict.why } : {}) },
        sharedSecretRegistry,
      ) as Record<string, JsonValue>,
      preview: verdict.preview,
    });

  /**
   * A click or key press: one `activate` call classifies where the input lands and commits it in
   * the same step. When it turns out to pay or send, the approval runs and a second `activate`
   * commits only if the page still shows exactly what Will approved.
   */
  const runActivation = Effect.fn("PageActionGate.runActivation")(function* <A>(
    spec: PageActionSpec<A, unknown, unknown>,
    action: "click" | "press",
  ) {
    const { caller, scope, toolName, operation, tabId, input } = spec;
    const origin = yield* originFor(caller, tabId);
    const site = yield* siteCapability(origin);
    const timeoutMs = typeof input.timeoutMs === "number" ? input.timeoutMs : ACTIVATE_TIMEOUT_MS;
    let resolvedTab = tabId;
    const activateOn = (authorized: Authorized, expect: ActivationExpectation) => {
      resolvedTab = authorized.tabId ?? tabId;
      return brokerCall<ActivateResult>(
        scope,
        resolvedTab,
        "activate",
        { action, input, site, expect } satisfies ActivateInput,
        timeoutMs + ACTIVATE_GRACE_MS,
      ).pipe(Effect.mapError(withholdSensitiveError));
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const ordinary = yield* actionFor(caller, toolName, operation, tabId, origin, input, {
        risk: "input",
        why: "",
        preview: null,
      });
      const first = yield* pipeline.run(
        caller,
        ordinary,
        (authorized) => activateOn(authorized, { kind: "ordinary" }),
        { recipient: null, redactResult: (result: ActivateResult) => result },
      );
      if (first.status === "changed" && first.code === "late-guard") {
        if (resolvedTab !== undefined) {
          reloadScopes.set(resolvedTab, scope);
          yield* control.markNeedsReload(resolvedTab, true);
        }
        return yield* browserToolFailure(
          "invalid_request",
          "This page was open before Wheelhouse could guard it, so nothing was clicked. The user now sees 'Let the agent use this tab' on it; ask them to click it (it reloads the page), then retry.",
        );
      }
      if (resolvedTab !== undefined) {
        reloadScopes.delete(resolvedTab);
        yield* control.markNeedsReload(resolvedTab, false);
      }
      if (first.status === "done") return {} as A;
      if (first.status === "changed") continue;
      if (first.status !== "approval") return yield* changedFailure();
      const bound = yield* actionFor(
        caller,
        toolName,
        operation,
        tabId,
        originOf(first.classification.preview?.target) ?? origin,
        input,
        first.classification,
      );
      const approved = yield* pipeline.run(
        caller,
        bound,
        (authorized) =>
          activateOn(authorized, {
            kind: "approved",
            risk: first.classification.risk,
            identity: first.identity,
          }),
        {
          recipient: first.classification.recipient,
          redactResult: (result: ActivateResult) => result,
        },
      );
      if (approved.status === "done") return {} as A;
      return yield* changedFailure();
    }
    return yield* changedFailure();
  });

  /** A dialog answer or a page script: read, classify, approve, re-read, run. */
  const runChecked = Effect.fn("PageActionGate.runChecked")(function* <A, E, R>(
    spec: PageActionSpec<A, E, R>,
  ): Effect.fn.Return<A, E | BrowserToolFailure | PreviewAutomationError, R> {
    const { caller, scope, toolName, operation, tabId, input, execute } = spec;
    const scriptWrite = operation === "evaluate";
    const read = (authorizedTab: PreviewTabId | undefined) =>
      scriptWrite ? readSurface(scope, authorizedTab) : readDialog(scope, authorizedTab);
    const page = yield* control.guard(
      caller,
      { toolName: PAGE_CHECK_TOOL, operation, tabId },
      (authorized) => read(authorized.tabId ?? tabId),
    );
    const origin = originOf(page.url) ?? (yield* originFor(caller, tabId));
    const site = yield* siteCapability(origin);
    const settings = (yield* ledger.list).settings;
    const classifyNow = (now: { url: string | null; dialog: string; probe: PageProbe | null }) =>
      classifyPageAction({
        operation: scriptWrite ? "scriptWrite" : "dialog",
        input,
        url: now.url,
        probe: now.probe,
        site,
        dialogMessage: now.dialog,
        scriptsAllowed: scriptsAllowedOn(settings, originOf(now.url)),
      });
    const verdict = classifyNow(page);
    const built = yield* actionFor(caller, toolName, operation, tabId, origin, input, verdict);
    const action =
      scriptWrite && !scriptsAllowedOn(settings, originOf(page.url))
        ? { ...built, askEachTime: true }
        : built;
    if (scriptWrite) {
      const timeOrigin = page.probe?.timeOrigin;
      if (page.url === null || timeOrigin === undefined)
        return yield* browserToolFailure(
          "invalid_request",
          "The page could not be read, so the script did not run. Try again once it has loaded.",
        );
      const pin: ScriptPin = { url: page.url, timeOrigin };
      return (yield* pipeline.run(
        caller,
        action,
        (authorized) =>
          brokerCall<unknown>(
            scope,
            authorized.tabId ?? tabId,
            "evaluate",
            { ...input, pin },
            SCRIPT_TIMEOUT_MS,
          ).pipe(
            Effect.mapError((error) =>
              isPinFailure(String((error as { readonly message?: unknown }).message ?? ""))
                ? changedFailure()
                : withholdSensitiveError(error),
            ),
          ),
        { recipient: verdict.recipient, redactResult: (result: unknown) => result },
      )) as A;
    }
    return yield* pipeline.run(
      caller,
      action,
      (authorized) =>
        (verdict.fingerprint === null
          ? Effect.void
          : read(authorized.tabId ?? tabId).pipe(
              Effect.flatMap((now) => {
                const again = classifyNow(now);
                return again.fingerprint === verdict.fingerprint && again.risk === verdict.risk
                  ? Effect.void
                  : Effect.fail(changedFailure());
              }),
            )
        ).pipe(Effect.andThen(execute(authorized))),
      { recipient: verdict.recipient, redactResult: (result: A) => result },
    );
  });

  const run: PageActionGateService["run"] = Effect.fn("PageActionGate.run")(function* <A, E, R>(
    spec: PageActionSpec<A, E, R>,
  ): Effect.fn.Return<A, E | BrowserToolFailure | PreviewAutomationError, R> {
    const { caller, toolName, operation, tabId, input, execute } = spec;
    if (READ_OPERATIONS.has(operation))
      return yield* control.guard(caller, { toolName, operation, tabId }, execute);
    if (operation === "click" || operation === "press") {
      if (operation === "press" && pressedChord(input) === null)
        return yield* browserToolFailure(
          "invalid_request",
          "Press one key, optionally with modifiers, such as 'Enter' or 'Control+Enter'.",
        );
      return yield* runActivation<A>(spec as PageActionSpec<A, unknown, unknown>, operation);
    }
    if (operation === "dialog" || operation === "evaluate") return yield* runChecked(spec);
    const fixed = classifyPageAction({
      operation: operation as PageOperation,
      input,
      url: null,
      probe: null,
      site: NO_SITE_CAPABILITY,
    });
    const origin = yield* originFor(caller, tabId);
    const action = yield* actionFor(caller, toolName, operation, tabId, origin, input, fixed);
    return yield* pipeline.run(caller, action, execute, {
      recipient: null,
      redactResult: (result: A) => result,
    });
  });

  const preview: PageActionGateService["preview"] = (spec) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* resolveCaller(spec.toolName).pipe(
        Effect.provideService(AgentControl, control),
        Effect.provideService(AgentIdentities, identities),
      );
      return yield* run({
        caller,
        scope,
        toolName: spec.toolName,
        operation: spec.operation,
        tabId: spec.tabId,
        input: spec.input,
        execute: () => spec.run,
      });
    }).pipe(
      Effect.mapError((error) =>
        isBrowserToolFailure(error) ? asOrchestratorFailure(error) : error,
      ),
    ) as never;

  /**
   * After "Let the agent use this tab" (or any reload) the lent tab's new document is read from
   * the guard world: once its guard runs first, the chip comes down without waiting for a click.
   */
  yield* control.onReloadedLease((tabId) =>
    Effect.gen(function* () {
      const scope = reloadScopes.get(tabId);
      if (scope === undefined) return;
      const read = yield* brokerCall<ActivateResult>(scope, tabId, "activate", {
        action: "inspect",
        input: {},
        site: NO_SITE_CAPABILITY,
        expect: { kind: "ordinary" },
      } satisfies ActivateInput).pipe(Effect.orElseSucceed(() => null));
      if (read?.status !== "read" || !read.first) return;
      reloadScopes.delete(tabId);
      yield* control.markNeedsReload(tabId, false);
    }),
  );

  return PageActionGate.of({ run, preview });
});

export const layer = Layer.effect(PageActionGate, make());
