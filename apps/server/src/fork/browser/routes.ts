import {
  AgentLeaseInput,
  type EnvironmentId,
  LendTabInput,
  ListAuditInput,
  OutsideClientId,
  ResolveHandoffInput,
  RespondToLendRequestInput,
  StopAgentInput,
  type AgentStopOutcome,
  AGENT_ROUTES,
  AgentBindResult,
  AgentControlEvent,
  AgentHumanInput,
  AgentInventory,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { requestUrl } from "../../requestUrl.ts";
import { desktopAdminOnly, desktopOnly } from "../http/routeAuth.ts";
import { AgentControl } from "./agents/AgentControl.ts";
import {
  AGENT_IDENTITY_COOKIE,
  AGENT_IDENTITY_PATH,
  AgentIdentities,
  type IdentityPage,
} from "./agents/identities.ts";
import { BrowserToolFailure } from "./agents/errors.ts";

const JSON_MAX_BODY_BYTES = 512 * 1024;
const NO_STORE = { "cache-control": "no-store" };
const HEARTBEAT_INTERVAL = "15 seconds";

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

type Access = "desktop-link" | "administration";

const readBody = <S extends Schema.Top>(schema: S) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (Number(request.headers["content-length"] ?? "0") > JSON_MAX_BODY_BYTES)
      return Option.none();
    return yield* request.json.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.option,
    );
  }) as Effect.Effect<
    Option.Option<S["Type"]>,
    never,
    HttpServerRequest.HttpServerRequest | S["DecodingServices"]
  >;

const failureResponse = (failure: BrowserToolFailure) =>
  json({ error: failure.code, message: failure.message }, 409);

const authorized = <E, R>(
  access: Access,
  handle: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => (access === "administration" ? desktopAdminOnly(handle) : desktopOnly(handle));

const withBody = <S extends Schema.Top, E, R>(
  access: Access,
  schema: S,
  handle: (body: S["Type"]) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  authorized(
    access,
    Effect.gen(function* () {
      const body = yield* readBody(schema);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      return yield* handle(body.value);
    }),
  );

const ok = json({ ok: true });

const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(AgentControlEvent));

const eventsResponse = (events: Stream.Stream<AgentControlEvent>) => {
  const lines = events.pipe(
    Stream.mapEffect((event) =>
      encodeEvent(event).pipe(
        Effect.map((line) => [`${line}\n`]),
        Effect.catch(() =>
          Effect.logWarning("Dropped an agent event that failed to encode.").pipe(Effect.as([])),
        ),
      ),
    ),
    Stream.flattenIterable,
  );
  const heartbeat = Stream.tick(HEARTBEAT_INTERVAL).pipe(Stream.map(() => "\n"));
  return HttpServerResponse.stream(
    lines.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }), Stream.encodeText),
    {
      contentType: "application/x-ndjson",
      headers: { "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
    },
  );
};

const ClientInput = Schema.Struct({ clientId: OutsideClientId });

const decodeListAudit = Schema.decodeOption(ListAuditInput);

const IDENTITY_FORM_MAX_BYTES = 4_096;

const IDENTITY_PAGE_HEADERS = {
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

const identityPage = (page: IdentityPage) =>
  HttpServerResponse.text(page.html, {
    status: page.status,
    contentType: "text/html; charset=utf-8",
    headers: IDENTITY_PAGE_HEADERS,
  });

/** The step's ticket rides in this cookie, scoped to the step's path and never readable by script. */
const identityCookie = (
  request: HttpServerRequest.HttpServerRequest,
  ticket: string,
  maxAgeSeconds: number,
) => {
  const secure = Option.match(requestUrl(request), {
    onNone: () => false,
    onSome: (url) => url.protocol === "https:",
  });
  return `${AGENT_IDENTITY_COOKIE}=${ticket}; Path=${AGENT_IDENTITY_PATH}; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
};

/** The browser session the request came with, which the step compares to the one that approved. */
const browserSessionOf = Effect.fn("SlpBrowserRoutes.browserSessionOf")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  return Option.isSome(session) && session.value.method === "browser-session-cookie"
    ? session.value.sessionId
    : undefined;
});

export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const control = yield* AgentControl;
    const identities = yield* AgentIdentities;
    const environmentId: EnvironmentId = yield* (yield* ServerEnvironment.ServerEnvironment)
      .getEnvironmentId;
    const add = (
      method: "GET" | "POST",
      path: HttpRouter.PathInput,
      handle: Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        never,
        HttpServerRequest.HttpServerRequest | EnvironmentAuth.EnvironmentAuth
      >,
    ) => router.add(method, path, handle);

    yield* add(
      "GET",
      AGENT_ROUTES.events,
      authorized("desktop-link", Effect.succeed(eventsResponse(control.desktopEvents))),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.inventory,
      withBody("desktop-link", AgentInventory, (inventory) =>
        control.pushInventory(inventory).pipe(Effect.as(ok)),
      ),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.bindResult,
      withBody("desktop-link", AgentBindResult, (result) =>
        control.bindResult(result).pipe(Effect.as(ok)),
      ),
    );
    yield* add(
      "GET",
      AGENT_ROUTES.activity,
      authorized("desktop-link", control.activity.pipe(Effect.map((activity) => json(activity)))),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.lend,
      withBody("administration", LendTabInput, (input) =>
        input.thread.environmentId !== environmentId
          ? Effect.succeed(
              json(
                {
                  error: "browser_unavailable",
                  message: "Lend tabs only to threads on this machine.",
                },
                409,
              ),
            )
          : control
              .threadCaller(
                { threadId: input.thread.threadId, providerInstanceId: null },
                environmentId,
              )
              .pipe(
                Effect.flatMap((caller) => control.lendFromUser(input, caller)),
                Effect.map((lease) => json(lease)),
                Effect.catchTags({
                  BrowserToolFailure: (failure) => Effect.succeed(failureResponse(failure)),
                }),
              ),
      ),
    );
    const leaseRoute = (
      path: HttpRouter.PathInput,
      run: (input: AgentLeaseInput) => Effect.Effect<void>,
    ) =>
      add(
        "POST",
        path,
        withBody("administration", AgentLeaseInput, (input) => run(input).pipe(Effect.as(ok))),
      );
    yield* leaseRoute(AGENT_ROUTES.returnTab, (input) => control.returnLease(input.leaseId));
    yield* leaseRoute(AGENT_ROUTES.takeOver, (input) => control.takeOver(input.leaseId));
    yield* leaseRoute(AGENT_ROUTES.handBack, (input) => control.handBack(input.leaseId));
    const stopped = (outcome: AgentStopOutcome) => json({ ok: true, ...outcome });
    yield* add(
      "POST",
      AGENT_ROUTES.stop,
      withBody("administration", AgentLeaseInput, (input) =>
        control.stopLease(input.leaseId).pipe(Effect.map(stopped)),
      ),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.stopAll,
      authorized("administration", control.stopAll.pipe(Effect.map(stopped))),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.stopAgent,
      withBody("administration", StopAgentInput, (input) =>
        control.stopThread(input.threadId).pipe(Effect.map(stopped)),
      ),
    );
    yield* add(
      "GET",
      AGENT_ROUTES.pending,
      authorized(
        "administration",
        control.pendingRequests.pipe(Effect.map((pending) => json(pending))),
      ),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.humanInput,
      withBody("desktop-link", AgentHumanInput, (input) =>
        control.humanInput(input.tabId).pipe(Effect.as(ok)),
      ),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.respondToLendRequest,
      withBody("administration", RespondToLendRequestInput, (input) =>
        control.respondToLendRequest(input).pipe(Effect.as(ok)),
      ),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.resolveHandoff,
      withBody("administration", ResolveHandoffInput, (input) =>
        control.resolveHandoff(input).pipe(Effect.as(ok)),
      ),
    );
    yield* add(
      "GET",
      AGENT_ROUTES.audit,
      authorized(
        "administration",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const url = requestUrl(request);
          const params = Option.isSome(url) ? url.value.searchParams : new URLSearchParams();
          const decoded = decodeListAudit({
            ...(params.has("limit") ? { limit: Number(params.get("limit")) } : {}),
            ...(params.has("beforeId") ? { beforeId: Number(params.get("beforeId")) } : {}),
          });
          if (Option.isNone(decoded)) return json({ error: "bad_request" }, 400);
          return json({ entries: yield* control.listAudit(decoded.value) });
        }),
      ),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.clearAudit,
      authorized("administration", control.clearAudit.pipe(Effect.as(ok))),
    );
    yield* add(
      "GET",
      AGENT_ROUTES.grants,
      authorized(
        "administration",
        control.listGrants.pipe(Effect.map((grants) => json({ grants }))),
      ),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.resumeGrant,
      withBody("administration", ClientInput, (input) =>
        control.resumeGrant(input.clientId).pipe(Effect.as(ok)),
      ),
    );
    yield* add(
      "POST",
      AGENT_ROUTES.revokeGrant,
      withBody("administration", ClientInput, (input) =>
        control
          .revokeGrant(input.clientId)
          .pipe(Effect.map(({ saved }) => json({ ok: true, saved }))),
      ),
    );
    yield* add(
      "GET",
      AGENT_IDENTITY_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const viewer = yield* browserSessionOf(request);
        const handoff = new URL(request.url, "http://localhost").searchParams.get("handoff");
        if (handoff === null)
          return identityPage(
            yield* identities.page(request.cookies[AGENT_IDENTITY_COOKIE] ?? "", viewer),
          );
        const opened = yield* identities.open(handoff, viewer);
        if ("html" in opened) return identityPage(opened);
        return HttpServerResponse.empty({
          status: 303,
          headers: {
            ...IDENTITY_PAGE_HEADERS,
            location: AGENT_IDENTITY_PATH,
            "set-cookie": identityCookie(request, opened.ticket, opened.maxAgeSeconds),
          },
        });
      }),
    );
    yield* add(
      "POST",
      AGENT_IDENTITY_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (Number(request.headers["content-length"] ?? "0") > IDENTITY_FORM_MAX_BYTES)
          return identityPage({ status: 413, html: "" });
        const body = yield* request.text.pipe(
          Effect.provideService(
            HttpIncomingMessage.MaxBodySize,
            ByteSize.bytes(IDENTITY_FORM_MAX_BYTES),
          ),
          Effect.orElseSucceed(() => ""),
        );
        const form = new URLSearchParams(body);
        const decided = yield* identities.decide({
          ticket: request.cookies[AGENT_IDENTITY_COOKIE] ?? "",
          csrf: form.get("csrf") ?? "",
          identity: form.get("identity") ?? "",
          machine: form.get("machine") ?? "",
          viewer: yield* browserSessionOf(request),
        });
        return "redirectTo" in decided
          ? HttpServerResponse.empty({
              status: 303,
              headers: {
                ...IDENTITY_PAGE_HEADERS,
                location: decided.redirectTo,
                "set-cookie": identityCookie(request, "", 0),
              },
            })
          : identityPage(decided);
      }),
    );
  }),
);
