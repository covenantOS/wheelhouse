import {
  IsoDateTime,
  KEYSTONE_HTTP_PREFIX,
  PolicyActionKind,
  PolicyEvaluationRequest,
  PolicyKillSwitchState,
  PolicyMode,
  TeachKeystoneScript,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { activeAreaDatabaseStats } from "../areaDatabase.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { desktopOnly } from "../http/routeAuth.ts";
import { KeystoneStore, MAX_ROUTINE_STATUS_LIMIT } from "./store.ts";

const NO_STORE = { "cache-control": "no-store" };
const JSON_MAX_BODY_BYTES = 512 * 1024;

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const readBody = Effect.fn("Keystone.readBody")(function* <S extends Schema.Top>(schema: S) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > JSON_MAX_BODY_BYTES) return Option.none();
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.option,
  );
});

const UpsertRuleBody = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  originPattern: TrimmedNonEmptyString,
  action: Schema.Union([PolicyActionKind, Schema.Literal("*")]),
  mode: PolicyMode,
  reason: Schema.String,
});

const KillSwitchBody = Schema.Struct({
  sessionId: Schema.optional(TrimmedNonEmptyString),
  reason: Schema.optional(Schema.String),
});

const ResetKillSwitchBody = Schema.Struct({
  sessionId: Schema.optional(TrimmedNonEmptyString),
});

const AppendReceiptBody = Schema.Struct({
  sessionId: Schema.optional(Schema.NullOr(Schema.String)),
  agentId: TrimmedNonEmptyString,
  origin: Schema.String,
  action: PolicyActionKind,
  toolName: TrimmedNonEmptyString,
  decision: PolicyMode,
  reason: Schema.String,
  args: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  ok: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String)),
});

const SaveTaughtToolBody = Schema.Struct({
  origin: Schema.String,
  script: TeachKeystoneScript,
});

const EnqueueApprovalBody = Schema.Struct({
  sessionId: Schema.optional(Schema.NullOr(Schema.String)),
  agentId: TrimmedNonEmptyString,
  origin: Schema.String,
  action: PolicyActionKind,
  summary: TrimmedNonEmptyString,
  targetLabel: Schema.optional(Schema.NullOr(Schema.String)),
  target: Schema.optional(Schema.NullOr(Schema.String)),
  operationHash: Schema.optional(TrimmedNonEmptyString),
  amountLabel: Schema.optional(Schema.NullOr(Schema.String)),
});

const ResolveApprovalBody = Schema.Struct({
  id: TrimmedNonEmptyString,
  approved: Schema.Boolean,
});

const LegacyDesktopCutoverBody = Schema.Struct({
  sourceId: TrimmedNonEmptyString,
  rules: Schema.Array(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      originPattern: TrimmedNonEmptyString,
      action: Schema.Union([PolicyActionKind, Schema.Literal("*")]),
      mode: PolicyMode,
      reason: Schema.String,
      updatedAt: IsoDateTime,
    }),
  ),
  killSwitch: Schema.optional(Schema.NullOr(PolicyKillSwitchState)),
});

const parseBoundedLimit = (raw: string | null, fallback: number): number => {
  if (raw === null) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(1, Math.min(Math.floor(parsed), MAX_ROUTINE_STATUS_LIMIT));
};

const readQueryLimit = (url: string, key: string, fallback: number): number => {
  try {
    const parsed = new URL(url, "http://127.0.0.1");
    return parseBoundedLimit(parsed.searchParams.get(key), fallback);
  } catch {
    return fallback;
  }
};

const failed = (error: unknown) =>
  Effect.succeed(
    json(
      {
        error: "keystone_store_failed",
        message: error instanceof Error ? error.message : "The Keystone store request failed.",
      },
      500,
    ),
  );

const statusRoute = HttpRouter.add(
  "GET",
  `${KEYSTONE_HTTP_PREFIX}/status`,
  desktopOnly(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const rulesLimit = readQueryLimit(request.url, "rulesLimit", MAX_ROUTINE_STATUS_LIMIT);
      const approvalsLimit = readQueryLimit(
        request.url,
        "approvalsLimit",
        MAX_ROUTINE_STATUS_LIMIT,
      );
      const receiptsLimit = readQueryLimit(request.url, "receiptsLimit", 25);
      const store = yield* KeystoneStore;
      const [killSwitch, rules, pendingApprovals, recentReceipts, integrity] = yield* Effect.all([
        store.getKillSwitch(),
        store.listRules(rulesLimit),
        store.listPendingApprovals(approvalsLimit),
        store.listReceipts(receiptsLimit),
        store.getReceiptIntegritySummary(),
      ]);
      return json({
        killSwitch,
        rules,
        pendingApprovals,
        recentReceipts,
        receiptChainValid: integrity.valid,
        receiptCount: integrity.count,
        database: activeAreaDatabaseStats(),
      });
    }).pipe(Effect.catch(failed)),
  ),
);

const getKillSwitchRoute = HttpRouter.add(
  "GET",
  `${KEYSTONE_HTTP_PREFIX}/kill-switch`,
  desktopOnly(
    KeystoneStore.pipe(
      Effect.flatMap((store) => store.getKillSwitch()),
      Effect.map(json),
      Effect.catch(failed),
    ),
  ),
);

const rulesRoute = HttpRouter.add(
  "POST",
  `${KEYSTONE_HTTP_PREFIX}/rules`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(UpsertRuleBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const store = yield* KeystoneStore;
      return json(yield* store.upsertRule(body.value));
    }).pipe(Effect.catch(failed)),
  ),
);

const evaluateRoute = HttpRouter.add(
  "POST",
  `${KEYSTONE_HTTP_PREFIX}/evaluate`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(PolicyEvaluationRequest);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const store = yield* KeystoneStore;
      return json(yield* store.evaluatePolicy(body.value));
    }).pipe(Effect.catch(failed)),
  ),
);

const enqueueApprovalRoute = HttpRouter.add(
  "POST",
  `${KEYSTONE_HTTP_PREFIX}/approvals/enqueue`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(EnqueueApprovalBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const store = yield* KeystoneStore;
      return json(yield* store.enqueueApproval(body.value), 201);
    }).pipe(Effect.catch(failed)),
  ),
);

const resolveApprovalRoute = HttpRouter.add(
  "POST",
  `${KEYSTONE_HTTP_PREFIX}/approvals/resolve`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(ResolveApprovalBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const store = yield* KeystoneStore;
      return json(yield* store.resolveApproval(body.value.id, body.value.approved));
    }).pipe(Effect.catch(failed)),
  ),
);

const killSwitchRoute = HttpRouter.add(
  "POST",
  `${KEYSTONE_HTTP_PREFIX}/kill-switch`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(KillSwitchBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const store = yield* KeystoneStore;
      // Commit durable kill-switch first, then halt active server executors before replying.
      const state = yield* store.triggerKillSwitch(body.value);
      const maybePipeline = yield* Effect.serviceOption(ActionPipeline);
      if (Option.isSome(maybePipeline)) {
        yield* maybePipeline.value.stopAll.pipe(Effect.ignore);
      }
      const maybeControl = yield* Effect.serviceOption(AgentControl);
      if (Option.isSome(maybeControl)) {
        yield* maybeControl.value.stopAll.pipe(Effect.ignore);
        if (typeof maybeControl.value.publishKeystoneKillSwitch === "function") {
          yield* maybeControl.value.publishKeystoneKillSwitch(state).pipe(Effect.ignore);
        }
      }
      return json(state);
    }).pipe(Effect.catch(failed)),
  ),
);

const resetKillSwitchRoute = HttpRouter.add(
  "POST",
  `${KEYSTONE_HTTP_PREFIX}/kill-switch/reset`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(ResetKillSwitchBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const store = yield* KeystoneStore;
      const state = yield* store.resetKillSwitch(body.value);
      const maybeControl = yield* Effect.serviceOption(AgentControl);
      if (
        Option.isSome(maybeControl) &&
        typeof maybeControl.value.publishKeystoneKillSwitch === "function"
      ) {
        yield* maybeControl.value.publishKeystoneKillSwitch(state).pipe(Effect.ignore);
      }
      return json(state);
    }).pipe(Effect.catch(failed)),
  ),
);

const listReceiptsRoute = HttpRouter.add(
  "GET",
  `${KEYSTONE_HTTP_PREFIX}/receipts`,
  desktopOnly(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const limit = readQueryLimit(request.url, "limit", MAX_ROUTINE_STATUS_LIMIT);
      const store = yield* KeystoneStore;
      const [receipts, verification] = yield* Effect.all([
        store.listReceipts(limit),
        store.getReceiptIntegritySummary(),
      ]);
      return json({ receipts, verification });
    }).pipe(Effect.catch(failed)),
  ),
);

const migrateLegacyDesktopRoute = HttpRouter.add(
  "POST",
  `${KEYSTONE_HTTP_PREFIX}/migrate-legacy-desktop`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(LegacyDesktopCutoverBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const store = yield* KeystoneStore;
      const result = yield* store.importLegacyDesktopState(body.value);
      if (result.killSwitchMerged) {
        const state = yield* store.getKillSwitch();
        const maybePipeline = yield* Effect.serviceOption(ActionPipeline);
        if (Option.isSome(maybePipeline) && state.globalRevoked) {
          yield* maybePipeline.value.stopAll.pipe(Effect.ignore);
        }
        const maybeControl = yield* Effect.serviceOption(AgentControl);
        if (Option.isSome(maybeControl)) {
          if (state.globalRevoked) {
            yield* maybeControl.value.stopAll.pipe(Effect.ignore);
          }
          if (typeof maybeControl.value.publishKeystoneKillSwitch === "function") {
            yield* maybeControl.value.publishKeystoneKillSwitch(state).pipe(Effect.ignore);
          }
        }
      }
      return json(result);
    }).pipe(Effect.catch(failed)),
  ),
);

const verifyReceiptsRoute = HttpRouter.add(
  "GET",
  `${KEYSTONE_HTTP_PREFIX}/receipts/verify`,
  desktopOnly(
    KeystoneStore.pipe(
      Effect.flatMap((store) => store.verifyReceiptChain()),
      Effect.map(json),
      Effect.catch(failed),
    ),
  ),
);

const appendReceiptRoute = HttpRouter.add(
  "POST",
  `${KEYSTONE_HTTP_PREFIX}/receipts`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(AppendReceiptBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const store = yield* KeystoneStore;
      return json(yield* store.appendReceipt(body.value), 201);
    }).pipe(Effect.catch(failed)),
  ),
);

const listTaughtToolsRoute = HttpRouter.add(
  "GET",
  `${KEYSTONE_HTTP_PREFIX}/taught-tools`,
  desktopOnly(
    KeystoneStore.pipe(
      Effect.flatMap((store) => store.listTaughtTools()),
      Effect.map((tools) => json({ tools })),
      Effect.catch(failed),
    ),
  ),
);

const saveTaughtToolRoute = HttpRouter.add(
  "POST",
  `${KEYSTONE_HTTP_PREFIX}/taught-tools`,
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(SaveTaughtToolBody);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const store = yield* KeystoneStore;
      yield* store.saveTaughtTool(body.value.origin, body.value.script);
      return json({ ok: true });
    }).pipe(Effect.catch(failed)),
  ),
);

export const layer = Layer.mergeAll(
  statusRoute,
  getKillSwitchRoute,
  rulesRoute,
  evaluateRoute,
  enqueueApprovalRoute,
  resolveApprovalRoute,
  killSwitchRoute,
  resetKillSwitchRoute,
  listReceiptsRoute,
  migrateLegacyDesktopRoute,
  verifyReceiptsRoute,
  appendReceiptRoute,
  listTaughtToolsRoute,
  saveTaughtToolRoute,
);
