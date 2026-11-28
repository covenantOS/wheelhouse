/**
 * Site to API: taught origins' XHR/fetch calls become typed
 * endpoints; `site_call` replays them as the site itself inside a live tab through the preview
 * broker's `evaluate` op, so cookies, CSRF and CORS behave exactly as the app's own code.
 */
import {
  ActionStepId,
  type PreviewAutomationError,
  SITE_CALL_MAX_BODY_CHARS,
  SITE_ENDPOINT_VERIFIED_TTL_MS,
  SiteEndpointId,
  type AgentAction,
  type CapturedHeader,
  type JsonValue,
  type PreviewTabId,
  type RiskClass,
  type SiteCallResult,
  type SiteEndpoint,
  type SiteEndpointVerification,
  type SitePageControls,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { SqlError } from "effect/sql/SqlError";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import { type AgentCaller, AgentControl, callerThreadId } from "../browser/agents/AgentControl.ts";
import { type BrowserToolFailure, browserToolFailure } from "../browser/agents/errors.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { areaDatabasePath } from "../areaDatabase.ts";
import { buildCallPlan, siteCallExpression, type CallPlan } from "./callPlan.ts";
import { inferEndpoints, nameFor, namespaceFor, type EndpointDraft } from "./inference.ts";
import { toSiteToolRows } from "./keystone.ts";
import { PROBE_SOURCE } from "./headers.ts";
import {
  approvedSchema,
  disclosableFields,
  projectDisclosed,
  projectionCovers,
  undisclosedResult,
  type DisclosureField,
} from "./outputPolicy.ts";
import { redactJson } from "./redact.ts";
import { endpointRiskFloor, maxRisk, overriddenRisk, siteCallRisk } from "./riskFloor.ts";
import type { CapturedBatch, CapturedSample } from "./samples.ts";
import { openSiteToolsStore, type SiteToolsStore } from "./store.ts";
import { applyName, kindOfPlaceholder, unnamedParts, type UnnamedPart } from "./review.ts";
import {
  makeStructureLedger,
  placeholderFor,
  type ApprovedWords,
  type NetworkWatch,
  type StructureLedger,
} from "./tapCore.ts";

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const randomId = () => SecureRandom.uuidV4Unsafe().replaceAll("-", "");

const originOf = (url: string): string => {
  const parsed = new URL(url);
  return parsed.origin;
};

const normalizeOrigin = (origin: string): string => origin.replace(/\/+$/, "");

const agentKeyOf = (caller: AgentCaller) =>
  caller.principal._tag === "Thread"
    ? (`thread:${caller.principal.threadId}` as const)
    : (`client:${caller.principal.clientId}` as const);

/** What the taps need to render words: the shared salt and the words Will approved. */
export interface TapConfig {
  readonly salt: string;
  readonly structural: ApprovedWords;
}

export interface EndpointReview {
  readonly endpoint: SiteEndpoint;
  readonly unnamed: ReadonlyArray<UnnamedPart>;
  readonly markedRead: boolean;
  /** Response fields Will can approve, and the ones he approved (null: nothing disclosed). */
  readonly fields: ReadonlyArray<DisclosureField>;
  readonly disclosure: ReadonlyArray<DisclosureField> | null;
}

export type SetDisclosureResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "unknown-endpoint" | "unknown-fields";
      readonly fields: ReadonlyArray<string>;
    };

const UNDISCLOSED_HINT =
  "Will has not approved any response fields for this tool, so only the status class and whether the call succeeded come back. Ask him to approve fields in the site tools review.";

export type NameWordResult =
  | { readonly ok: true; readonly renamed: number }
  | { readonly ok: false; readonly reason: "not-a-placeholder" | "bad-word" | "mismatch" };

const NAMEABLE_WORD = /^[@$]?[A-Za-z_][A-Za-z0-9_.[\]-]{0,63}$/;

export class SiteTools extends Context.Service<
  SiteTools,
  {
    readonly setTaught: (
      origin: string,
      enabled: boolean,
    ) => Effect.Effect<void, BrowserToolFailure | SqlError>;
    readonly isTaught: (origin: string) => Effect.Effect<boolean, SqlError>;
    /** The page controls the origin's site skill names, or null when it names none. */
    readonly pageControls: (origin: string) => Effect.Effect<SitePageControls | null, SqlError>;
    readonly setPageControls: (
      origin: string,
      controls: SitePageControls,
    ) => Effect.Effect<void, BrowserToolFailure | SqlError>;
    /** Origins the taps capture: taught ones, plus whatever the event hub asks for. */
    readonly captureOrigins: Effect.Effect<ReadonlySet<string>, SqlError>;
    /**
     * Extra capture requests (network subscriptions) the event hub registers; keyed by tab so a
     * subscription can turn capture on without teaching the whole origin.
     */
    readonly extraCaptureCheck: (
      origin: string,
      tabId: string | undefined,
    ) => Effect.Effect<boolean>;
    readonly registerCaptureCheck: (
      check: (origin: string, tabId: string | undefined) => boolean,
    ) => Effect.Effect<void>;
    /** Equals predicates the taps evaluate next to the raw values (from the event hub). */
    readonly networkWatches: (tabId: string) => ReadonlyArray<NetworkWatch>;
    readonly registerWatchSource: (
      source: (tabId: string) => ReadonlyArray<NetworkWatch>,
    ) => Effect.Effect<void>;
    /** Taps re-evaluate capture when teaching or network subscriptions change. */
    readonly notifyCaptureChanged: Effect.Effect<void>;
    readonly captureChanged: PubSub.PubSub<void>;
    readonly ingestBatch: (
      batch: CapturedBatch,
    ) => Effect.Effect<{ readonly stored: number }, SqlError>;
    readonly list: (
      origin: string | undefined,
    ) => Effect.Effect<ReadonlyArray<SiteEndpoint>, SqlError>;
    /** `site_tools`: an audited, stoppable read through the action pipeline. */
    readonly listFor: (
      caller: AgentCaller,
      origin: string,
    ) => Effect.Effect<ReadonlyArray<SiteEndpoint>, BrowserToolFailure>;
    /** `site_teach`: turning capture on is a state change the pipeline classifies and gates. */
    readonly teach: (
      caller: AgentCaller,
      tabId: PreviewTabId,
      enabled: boolean,
    ) => Effect.Effect<void, BrowserToolFailure>;
    readonly endpointFor: (tool: string) => Effect.Effect<SiteEndpoint | null, SqlError>;
    readonly call: (
      caller: AgentCaller,
      scope: McpInvocationContext.McpThreadInvocationScope,
      input: { readonly tool: string; readonly args: Record<string, JsonValue> },
    ) => Effect.Effect<SiteCallResult, BrowserToolFailure | PreviewAutomationError>;
    readonly overrideRisk: (
      endpointId: SiteEndpointId,
      risk: RiskClass,
    ) => Effect.Effect<void, SqlError>;
    /** Will's read mark from the site tools review: the only way a GET runs as a read. */
    readonly markRead: (
      endpointId: SiteEndpointId,
      marked: boolean,
    ) => Effect.Effect<boolean, SqlError>;
    readonly tapConfig: Effect.Effect<TapConfig, SqlError>;
    /** The server tap's ledger, kept in step with the salt and Will's approved words. */
    readonly ledger: StructureLedger;
    /**
     * Will names a placeholder in the review. The name is checked against the placeholder with the
     * salt, then approved for the origin and applied to every endpoint that carries it.
     */
    readonly nameWord: (
      origin: string,
      placeholder: string,
      word: string,
    ) => Effect.Effect<NameWordResult, SqlError>;
    readonly review: (origin: string) => Effect.Effect<ReadonlyArray<EndpointReview>, SqlError>;
    /** Will's disclosure policy for one endpoint; null clears it, so nothing is disclosed. */
    readonly setDisclosure: (
      endpointId: SiteEndpointId,
      fields: ReadonlyArray<DisclosureField> | null,
    ) => Effect.Effect<SetDisclosureResult, SqlError>;
    readonly keystoneRows: (
      origin: string | undefined,
    ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, SqlError>;
    /** Every batch that arrived (taught or not), for the event hub's network subscriptions. */
    readonly samples: PubSub.PubSub<CapturedBatch>;
    readonly probeSource: string;
    readonly store: SiteToolsStore;
  }
>()("t3/fork/siteTools/SiteTools") {}

const OPEN_BOOT_GRACE_MS = 15_000;
const OPEN_BOOT_POLL_MS = 400;

const make = Effect.gen(function* () {
  const store = yield* openSiteToolsStore(yield* areaDatabasePath("siteTools"));
  const samples = yield* PubSub.unbounded<CapturedBatch>();
  const captureChanged = yield* PubSub.sliding<void>(1);
  const notifyCaptureChanged = PubSub.publish(captureChanged, undefined).pipe(Effect.asVoid);
  const pipeline = yield* ActionPipeline;
  const control = yield* AgentControl;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const ledger = makeStructureLedger();
  const syncLedger = Effect.gen(function* () {
    const salt = yield* store.tapSalt();
    const structural = yield* store.structuralWords();
    ledger.configure({ salt: Uint8Array.from(Buffer.from(salt, "hex")), approved: structural });
    return { salt, structural } satisfies TapConfig;
  });
  yield* syncLedger;
  const extraChecks: Array<(origin: string, tabId: string | undefined) => boolean> = [];
  const watchSources: Array<(tabId: string) => ReadonlyArray<NetworkWatch>> = [];
  const networkWatches: SiteTools["Service"]["networkWatches"] = (tabId) =>
    watchSources.flatMap((source) => source(tabId));
  const registerWatchSource: SiteTools["Service"]["registerWatchSource"] = (source) =>
    Effect.sync(() => {
      watchSources.push(source);
    });

  const normalizeEndpoint = (endpoint: SiteEndpoint): SiteEndpoint => ({
    ...endpoint,
    origin: normalizeOrigin(endpoint.origin) as SiteEndpoint["origin"],
  });

  const setTaught: SiteTools["Service"]["setTaught"] = Effect.fn("SiteTools.setTaught")(
    function* (origin, enabled) {
      const clean = normalizeOrigin(origin);
      if (!URL.canParse(clean))
        return yield* browserToolFailure("invalid_request", `Not an origin: ${origin}`);
      if (enabled) yield* store.setTaught(clean, iso(yield* Clock.currentTimeMillis));
      else yield* store.setUntaught(clean);
      yield* notifyCaptureChanged;
    },
  );

  const isTaught: SiteTools["Service"]["isTaught"] = Effect.fn("SiteTools.isTaught")(
    function* (origin) {
      const origins = yield* store.taughtOrigins();
      return origins.has(normalizeOrigin(origin));
    },
  );

  const pageControls: SiteTools["Service"]["pageControls"] = (origin) =>
    store.pageControls(normalizeOrigin(origin));

  const setPageControls: SiteTools["Service"]["setPageControls"] = Effect.fn(
    "SiteTools.setPageControls",
  )(function* (origin, controls) {
    const clean = normalizeOrigin(origin);
    if (!URL.canParse(clean))
      return yield* browserToolFailure("invalid_request", `Not an origin: ${origin}`);
    yield* store.setPageControls(clean, controls, iso(yield* Clock.currentTimeMillis));
  });

  const captureOrigins = Effect.suspend(() =>
    Effect.map(store.taughtOrigins(), (origins) => origins as ReadonlySet<string>),
  );

  const extraCaptureCheck: SiteTools["Service"]["extraCaptureCheck"] = (origin, tabId) =>
    Effect.sync(() => extraChecks.some((check) => check(origin, tabId)));

  const registerCaptureCheck: SiteTools["Service"]["registerCaptureCheck"] = (check) =>
    Effect.sync(() => {
      extraChecks.push(check);
    });

  const verificationFor = (
    prior: SiteEndpointVerification,
    responseSchemaChanged: boolean,
  ): SiteEndpointVerification =>
    responseSchemaChanged ? { status: "unverified", verifiedAt: null } : prior;

  const draftToEndpoint = (
    draft: EndpointDraft & { matchesId?: string; observed: number },
    existing: SiteEndpoint | undefined,
    now: string,
  ): SiteEndpoint => {
    if (existing !== undefined) {
      const responseChanged =
        JSON.stringify(existing.responseSchema) !== JSON.stringify(draft.responseSchema);
      return normalizeEndpoint({
        id: existing.id,
        origin: draft.origin as SiteEndpoint["origin"],
        name: existing.name,
        description: draft.description.slice(0, 1_024),
        method: draft.method,
        pathTemplate: draft.pathTemplate as SiteEndpoint["pathTemplate"],
        querySchema: draft.querySchema as SiteEndpoint["querySchema"],
        bodySchema: draft.bodySchema as SiteEndpoint["bodySchema"],
        responseSchema: draft.responseSchema as SiteEndpoint["responseSchema"],
        headers: draft.headers as CapturedHeader[],
        risk: existing.riskOverriddenByWill ? maxRisk(existing.risk, draft.risk) : draft.risk,
        riskOverriddenByWill: existing.riskOverriddenByWill,
        verification: verificationFor(existing.verification, responseChanged),
        observedCount: existing.observedCount + draft.observed,
        updatedAt: now as SiteEndpoint["updatedAt"],
      });
    }
    return normalizeEndpoint({
      id: SiteEndpointId.make(`ep_${randomId()}`),
      origin: draft.origin as SiteEndpoint["origin"],
      name: draft.name as SiteEndpoint["name"],
      description: draft.description.slice(0, 1_024),
      method: draft.method,
      pathTemplate: draft.pathTemplate as SiteEndpoint["pathTemplate"],
      querySchema: draft.querySchema as SiteEndpoint["querySchema"],
      bodySchema: draft.bodySchema as SiteEndpoint["bodySchema"],
      responseSchema: draft.responseSchema as SiteEndpoint["responseSchema"],
      headers: draft.headers as CapturedHeader[],
      risk: draft.risk,
      riskOverriddenByWill: false,
      verification: { status: "unverified", verifiedAt: null },
      observedCount: draft.observed,
      updatedAt: now as SiteEndpoint["updatedAt"],
    });
  };

  const ingestBatch: SiteTools["Service"]["ingestBatch"] = Effect.fn("SiteTools.ingestBatch")(
    function* (batch) {
      // The hub sees every batch; rows are written only for taught origins.
      yield* PubSub.publish(samples, {
        ...batch,
        origin: normalizeOrigin(batch.origin),
        samples: batch.samples.map((sample) => ({
          ...sample,
          requestBody: redactJson(sample.requestBody) as typeof sample.requestBody,
          responseBody: redactJson(sample.responseBody) as typeof sample.responseBody,
        })),
      });
      const origin = normalizeOrigin(batch.origin);
      if (!(yield* store.taughtOrigins()).has(origin)) return { stored: 0 };
      const filtered = batch.samples.filter(
        (sample) => normalizeOrigin(originOf(sample.url)) === origin,
      );
      if (filtered.length === 0) return { stored: 0 };
      const clean: CapturedSample[] = filtered.map((sample) => ({
        ...sample,
        requestBody: redactJson(sample.requestBody) as CapturedSample["requestBody"],
        responseBody: redactJson(sample.responseBody) as CapturedSample["responseBody"],
      }));
      const existing = yield* store.listEndpoints(origin);
      const marks = yield* store.readMarks();
      const { updated, created } = inferEndpoints(origin, existing, clean, marks);
      const now = iso(yield* Clock.currentTimeMillis);
      const byId = new Map(existing.map((endpoint) => [endpoint.id, endpoint]));
      for (const draft of updated) {
        const row = byId.get(draft.matchesId as SiteEndpointId);
        if (row === undefined) continue;
        yield* store.saveEndpoint(draftToEndpoint(draft, row, now));
      }
      for (const draft of created)
        yield* store.saveEndpoint(draftToEndpoint(draft, undefined, now));
      return { stored: updated.length + created.length };
    },
  );

  const withFloors = (
    rows: ReadonlyArray<SiteEndpoint>,
    marks: ReadonlySet<string>,
  ): ReadonlyArray<SiteEndpoint> =>
    rows.map((row) => ({
      ...row,
      risk: maxRisk(row.risk, endpointRiskFloor(row, marks.has(row.id))),
    }));

  const list: SiteTools["Service"]["list"] = (origin) =>
    Effect.zipWith(
      store.listEndpoints(origin === undefined ? undefined : normalizeOrigin(origin)),
      store.readMarks(),
      withFloors,
    );

  const sqlFailure = (error: SqlError) => browserToolFailure("browser_unavailable", String(error));

  const listFor: SiteTools["Service"]["listFor"] = Effect.fn("SiteTools.listFor")(
    function* (caller, origin) {
      const clean = normalizeOrigin(origin);
      const action: AgentAction = {
        stepId: ActionStepId.make(`step_${randomId()}`),
        runId: null,
        agent: agentKeyOf(caller),
        toolName: "site_tools",
        operation: "site_tools",
        target: { _tag: "None" },
        risk: "read",
        reversibility: "reversible",
        argsRedacted: { origin: clean },
        preview: null,
        declaredOrigins: [],
        requestedAt: iso(yield* Clock.currentTimeMillis) as never,
      };
      return yield* pipeline.run(caller, action, () =>
        Effect.gen(function* () {
          const rows = yield* list(clean);
          const policies = yield* store.disclosures();
          return rows.map((row) => ({
            ...row,
            responseSchema: approvedSchema(policies.get(row.id) ?? []),
          }));
        }).pipe(Effect.mapError(sqlFailure)),
      );
    },
  );

  const heldTabOrigin = Effect.fn("SiteTools.heldTabOrigin")(function* (
    caller: AgentCaller,
    tabId: PreviewTabId,
  ) {
    const tabs = yield* control.tabs(caller, {});
    const item = tabs.items.find((entry) => entry.tabId === tabId);
    if (item !== undefined && item.leasedToCaller && item.origin !== null)
      return normalizeOrigin(item.origin);
    const activity = yield* control.activity;
    const owned = activity.backgroundTabs.find(
      (tab) => tab.tabId === tabId && tab.threadId === callerThreadId(caller.principal),
    );
    if (owned !== undefined && owned.origin !== null) return normalizeOrigin(owned.origin);
    return yield* browserToolFailure(
      "not_lent_to_caller",
      "site_teach needs a tab you hold; ask for one with browser_request_tab first.",
    );
  });

  const teach: SiteTools["Service"]["teach"] = Effect.fn("SiteTools.teach")(
    function* (caller, tabId, enabled) {
      if (caller.readOnly)
        return yield* browserToolFailure(
          "read_only_lease",
          "This client was approved for read-only access; it cannot change capture.",
        );
      const origin = yield* heldTabOrigin(caller, tabId);
      const action: AgentAction = {
        stepId: ActionStepId.make(`step_${randomId()}`),
        runId: null,
        agent: agentKeyOf(caller),
        toolName: "site_teach",
        operation: enabled ? "site_teach_on" : "site_teach_off",
        target: { _tag: "Tab", tabId, origin: origin as never },
        risk: enabled ? "submit" : "input",
        reversibility: "reversible",
        argsRedacted: { enabled },
        preview: enabled
          ? {
              summary: `Learn ${origin}'s API calls from every tab on that site.`,
              recipients: [],
              body: null,
              amount: null,
              target: origin,
            }
          : null,
        declaredOrigins: [],
        requestedAt: iso(yield* Clock.currentTimeMillis) as never,
      };
      yield* pipeline.run(caller, action, () =>
        setTaught(origin, enabled).pipe(Effect.catchTags({ SqlError: sqlFailure })),
      );
    },
  );

  const endpointFor: SiteTools["Service"]["endpointFor"] = Effect.fn("SiteTools.endpointFor")(
    function* (tool) {
      const all = yield* store.listEndpoints(undefined);
      return all.find((endpoint) => endpoint.name === tool || endpoint.id === tool) ?? null;
    },
  );

  const markVerified = Effect.fn("SiteTools.markVerified")(function* (endpoint: SiteEndpoint) {
    yield* store.saveEndpoint({
      ...endpoint,
      verification: {
        status: "verified",
        verifiedAt: iso(yield* Clock.currentTimeMillis) as never,
      },
    });
  });

  const isVerificationCurrent = (endpoint: SiteEndpoint, nowMs: number) =>
    endpoint.verification.status === "verified" &&
    endpoint.verification.verifiedAt !== null &&
    nowMs - Date.parse(endpoint.verification.verifiedAt) < SITE_ENDPOINT_VERIFIED_TTL_MS;

  const invokeEvaluate = Effect.fn("SiteTools.invokeEvaluate")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId,
    expression: string,
  ) {
    return yield* broker.invoke<{
      readonly status: number;
      readonly body: unknown;
      readonly truncated: boolean;
      readonly unresolved: ReadonlyArray<string>;
      readonly blocked: "origin" | "redirect" | null;
    }>({
      scope,
      operation: "evaluate",
      input: { expression, awaitPromise: true },
      tabId,
      timeoutMs: 30_000,
    });
  });

  const waitForBoot = Effect.fn("SiteTools.waitForBoot")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    tabId: PreviewTabId,
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + OPEN_BOOT_GRACE_MS;
    for (;;) {
      const status = yield* broker
        .invoke<{ readonly loading: boolean }>({
          scope,
          operation: "status",
          input: {},
          tabId,
          timeoutMs: 10_000,
        })
        .pipe(Effect.option);
      if (status._tag === "Some" && !status.value.loading) return;
      if ((yield* Clock.currentTimeMillis) >= deadline) return;
      yield* Effect.sleep(OPEN_BOOT_POLL_MS);
    }
  });

  const pickTab = Effect.fn("SiteTools.pickTab")(function* (
    caller: AgentCaller,
    preferred: PreviewTabId | undefined,
    origin: string,
  ) {
    const tabs = yield* control.tabs(caller, {});
    if (preferred !== undefined) {
      const item = tabs.items.find((entry) => entry.tabId === preferred);
      if (item !== undefined && item.origin === origin) return preferred;
    }
    const leased = tabs.items.find(
      (item) =>
        item.leasedToCaller && item.awake && item.origin === origin && item.tabId !== undefined,
    );
    if (leased !== undefined) return leased.tabId!;
    const activity = yield* control.activity;
    const owned = activity.backgroundTabs.find(
      (tab) => tab.origin === origin && tab.threadId === callerThreadId(caller.principal),
    );
    return owned?.tabId;
  });

  const openBackgroundTab = Effect.fn("SiteTools.openBackgroundTab")(function* (
    caller: AgentCaller,
    scope: McpInvocationContext.McpThreadInvocationScope,
    origin: string,
  ) {
    const profileId = yield* control.profileForSpace(caller, undefined);
    const status = yield* broker.invoke<{
      readonly tabId: PreviewTabId | null;
      readonly loading: boolean;
      readonly url: string | null;
    }>({
      scope,
      operation: "open",
      input: { url: origin, profileId, open: false, show: false, reuseExistingTab: false },
      timeoutMs: 60_000,
    });
    if (status.tabId === null)
      return yield* browserToolFailure("browser_unavailable", "Could not open a background tab.");
    if (status.loading) yield* waitForBoot(scope, status.tabId);
    return status.tabId;
  });

  const call: SiteTools["Service"]["call"] = Effect.fn("SiteTools.call")(
    function* (caller, scope, input) {
      const endpoint = yield* endpointFor(input.tool).pipe(
        Effect.catchTags({
          SqlError: (error) => browserToolFailure("browser_unavailable", String(error)),
        }),
      );
      if (endpoint === null)
        return yield* browserToolFailure(
          "invalid_request",
          `No site tool named ${input.tool}. Call site_tools for this origin's list.`,
        );
      const plan = buildCallPlan(endpoint, input.args);
      if (plan.refused !== null)
        return yield* browserToolFailure(
          "invalid_request",
          `${endpoint.name} cannot run: ${plan.refused}`,
        );
      if (plan.missing.length > 0)
        return yield* browserToolFailure(
          "invalid_request",
          `Missing args for ${endpoint.name}: ${plan.missing.join(", ")}`,
        );
      const marks = yield* store.readMarks().pipe(
        Effect.catchTags({
          SqlError: (error) => browserToolFailure("browser_unavailable", String(error)),
        }),
      );
      const risk = siteCallRisk(endpoint, input.args, marks.has(endpoint.id));
      const action: AgentAction = {
        stepId: ActionStepId.make(`step_${randomId()}`),
        runId: null,
        agent: agentKeyOf(caller),
        toolName: "site_call",
        operation: "site_call",
        target: { _tag: "SiteTool", origin: endpoint.origin, endpointId: endpoint.id },
        risk,
        reversibility:
          risk === "read"
            ? "reversible"
            : risk === "money" || risk === "destructive"
              ? "irreversible"
              : "compensable",
        argsRedacted: redactJson(input.args) as Record<string, JsonValue>,
        preview: null,
        declaredOrigins: [endpoint.origin],
        requestedAt: iso(yield* Clock.currentTimeMillis) as never,
      };
      return yield* pipeline.run(caller, action, (authorized) =>
        Effect.gen(function* () {
          const origin = normalizeOrigin(endpoint.origin);
          const tabId =
            (yield* pickTab(caller, authorized.tabId, origin)) ??
            (yield* openBackgroundTab(caller, scope, origin));
          const result = yield* invokeEvaluate(
            scope,
            tabId,
            siteCallExpression(plan, SITE_CALL_MAX_BODY_CHARS),
          );
          if (result.blocked === "origin")
            return yield* browserToolFailure(
              "invalid_request",
              `${endpoint.name} was not sent: the tab or URL is not on ${origin}.`,
            );
          if (result.blocked === "redirect")
            return yield* browserToolFailure(
              "invalid_request",
              `${endpoint.name} answered with a redirect, which site calls never follow.`,
            );
          const policy = (yield* store
            .disclosures()
            .pipe(Effect.orElseSucceed(() => new Map()))).get(endpoint.id);
          const projected = policy === undefined ? null : projectDisclosed(policy, result.body);
          if (
            risk === "read" &&
            result.status < 400 &&
            policy !== undefined &&
            projectionCovers(policy, projected) &&
            !isVerificationCurrent(endpoint, yield* Clock.currentTimeMillis)
          )
            // Verification is bookkeeping — a failed write must not fail the call.
            yield* markVerified(endpoint).pipe(Effect.ignore);
          if (projected === null) {
            const outcome = undisclosedResult(result.status);
            return {
              status: outcome.status,
              body: {
                disclosed: false,
                outcome: outcome.outcome,
                statusClass: outcome.statusClass,
                hint: UNDISCLOSED_HINT,
              },
              truncated: false,
              ranInTab: tabId,
            } satisfies SiteCallResult;
          }
          const body: JsonValue = projected;
          return {
            status: result.status,
            body,
            truncated: result.truncated,
            ranInTab: tabId,
          } satisfies SiteCallResult;
        }),
      );
    },
  );

  const overrideRisk: SiteTools["Service"]["overrideRisk"] = Effect.fn("SiteTools.overrideRisk")(
    function* (endpointId, risk) {
      const rows = yield* store.listEndpoints(undefined);
      const endpoint = rows.find((row) => row.id === endpointId);
      if (endpoint === undefined) return;
      const markedRead = risk === "read" && endpoint.method === "GET";
      const now = iso(yield* Clock.currentTimeMillis);
      yield* store.setMarkedRead(endpoint.id, markedRead, now);
      yield* store.saveEndpoint({
        ...endpoint,
        risk: overriddenRisk(endpoint, risk, markedRead),
        riskOverriddenByWill: true,
        updatedAt: now as never,
      });
    },
  );

  const markRead: SiteTools["Service"]["markRead"] = Effect.fn("SiteTools.markRead")(
    function* (endpointId, marked) {
      const rows = yield* store.listEndpoints(undefined);
      const endpoint = rows.find((row) => row.id === endpointId);
      if (endpoint === undefined || endpoint.method !== "GET") return false;
      const now = iso(yield* Clock.currentTimeMillis);
      yield* store.setMarkedRead(endpoint.id, marked, now);
      yield* store.saveEndpoint({
        ...endpoint,
        risk: marked
          ? overriddenRisk(endpoint, "read", true)
          : maxRisk(
              endpoint.risk === "read" ? "submit" : endpoint.risk,
              endpointRiskFloor(endpoint),
            ),
        updatedAt: now as never,
      });
      return true;
    },
  );

  const tapConfig: SiteTools["Service"]["tapConfig"] = Effect.suspend(() => syncLedger);

  const nameWord: SiteTools["Service"]["nameWord"] = Effect.fn("SiteTools.nameWord")(
    function* (rawOrigin, placeholder, rawWord) {
      const origin = normalizeOrigin(rawOrigin);
      const kind = kindOfPlaceholder(placeholder);
      if (kind === null) return { ok: false, reason: "not-a-placeholder" } as const;
      const word = rawWord.trim();
      if (!NAMEABLE_WORD.test(word)) return { ok: false, reason: "bad-word" } as const;
      const salt = Uint8Array.from(Buffer.from(yield* store.tapSalt(), "hex"));
      if (placeholderFor(salt, origin, kind, word) !== placeholder)
        return { ok: false, reason: "mismatch" } as const;
      const now = iso(yield* Clock.currentTimeMillis);
      yield* store.approveWord(origin, kind, word, now);
      const all = yield* store.listEndpoints(undefined);
      const used = new Set(all.map((row) => row.name as string));
      let renamed = 0;
      for (const row of all) {
        if (normalizeOrigin(row.origin) !== origin) continue;
        const next = applyName(row, placeholder, word);
        if (next === null) continue;
        let name = row.name as string;
        if (next.pathTemplate !== row.pathTemplate) {
          used.delete(name);
          const base = nameFor(namespaceFor(origin), row.method, next.pathTemplate);
          name = base;
          for (let suffix = 2; used.has(name); suffix++) name = `${base}${suffix}`;
          used.add(name);
        }
        yield* store.saveEndpoint({
          ...next,
          name: name as SiteEndpoint["name"],
          updatedAt: now as SiteEndpoint["updatedAt"],
        });
        renamed += 1;
      }
      yield* syncLedger;
      yield* notifyCaptureChanged;
      return { ok: true, renamed } as const;
    },
  );

  const review: SiteTools["Service"]["review"] = Effect.fn("SiteTools.review")(function* (origin) {
    const rows = yield* list(origin);
    const marks = yield* store.readMarks();
    const policies = yield* store.disclosures();
    return rows.map((endpoint) => ({
      endpoint,
      unnamed: unnamedParts(endpoint),
      markedRead: marks.has(endpoint.id),
      fields: disclosableFields(endpoint.responseSchema),
      disclosure: policies.get(endpoint.id) ?? null,
    }));
  });

  const setDisclosure: SiteTools["Service"]["setDisclosure"] = Effect.fn("SiteTools.setDisclosure")(
    function* (endpointId, fields) {
      const rows = yield* store.listEndpoints(undefined);
      const endpoint = rows.find((row) => row.id === endpointId);
      if (endpoint === undefined)
        return { ok: false, reason: "unknown-endpoint", fields: [] } as const;
      const now = iso(yield* Clock.currentTimeMillis);
      if (fields === null) {
        yield* store.setDisclosure(endpoint.id, null, now);
        return { ok: true } as const;
      }
      const offered = new Set(
        disclosableFields(endpoint.responseSchema).map(
          (field) => `${field.path}\u0000${field.type}`,
        ),
      );
      const unknown = fields
        .filter((field) => !offered.has(`${field.path}\u0000${field.type}`))
        .map((field) => field.path);
      if (unknown.length > 0)
        return { ok: false, reason: "unknown-fields", fields: unknown } as const;
      yield* store.setDisclosure(endpoint.id, fields, now);
      return { ok: true } as const;
    },
  );

  const keystoneRows: SiteTools["Service"]["keystoneRows"] = Effect.fn("SiteTools.keystoneRows")(
    function* (origin) {
      const rows = yield* list(origin);
      return toSiteToolRows(rows, yield* Clock.currentTimeMillis) as unknown as ReadonlyArray<
        Record<string, unknown>
      >;
    },
  );

  return SiteTools.of({
    setTaught,
    isTaught,
    pageControls,
    setPageControls,
    captureOrigins,
    extraCaptureCheck,
    registerCaptureCheck,
    notifyCaptureChanged,
    captureChanged,
    networkWatches,
    registerWatchSource,
    ingestBatch,
    list,
    listFor,
    teach,
    endpointFor,
    call,
    overrideRisk,
    markRead,
    tapConfig,
    ledger,
    nameWord,
    review,
    setDisclosure,
    keystoneRows,
    samples,
    probeSource: PROBE_SOURCE,
    store,
  });
});

export const layer = Layer.effect(SiteTools, make);

/** What the desktop taps learn: probe + teach state; values never travel either direction. */
export type { CapturedBatch, CapturedSample, CallPlan };
