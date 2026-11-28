/**
 * The human API over HTTP: the inbox the browser and the
 * phone read, the answers they send back, the stop the phone sends, and the co-browsing grants.
 */
import { HUMAN_HTTP_PREFIX, HumanAnswer, HumanStopInput, type RiskClass } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { desktopOnly, desktopOrPairedPhone, RouteSession } from "../http/routeAuth.ts";
import { phoneRuns } from "./phoneRuns.ts";
import { CoBrowse, type CoBrowseOwner, type CoBrowseTarget } from "./CoBrowse.ts";
import { guestAction } from "./guestActions.ts";
import { HumanService } from "./HumanService.ts";

const NO_STORE = { "cache-control": "no-store" };
const JSON_MAX_BODY_BYTES = 512 * 1024;

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

/** The session that owns a grant or a co-browsing session. */
const ownerOf = (session: EnvironmentAuth.AuthenticatedSession): CoBrowseOwner => ({
  sessionId: session.sessionId,
  subject: session.subject,
});

type Guard = <E, R>(
  run: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  R | HttpServerRequest.HttpServerRequest | EnvironmentAuth.EnvironmentAuth
>;

const phone =
  (access: Parameters<typeof desktopOrPairedPhone>[0]): Guard =>
  (run) =>
    desktopOrPairedPhone(access, run);

const readBody = Effect.fn("Human.readBody")(function* <S extends Schema.Top>(schema: S) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > JSON_MAX_BODY_BYTES) return Option.none();
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.option,
  );
});

const withBody = <S extends Schema.Top, E, R>(
  schema: S,
  guard: Guard,
  handle: (
    body: S["Type"],
    session: EnvironmentAuth.AuthenticatedSession,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  guard(
    Effect.gen(function* () {
      const body = yield* readBody(schema);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      const { session } = yield* RouteSession;
      return yield* handle(body.value, session);
    }),
  );

const failed = (message: string) => json({ error: "human_failed", message }, 409);

const PresenceInput = Schema.Struct({
  device: Schema.Literals(["browser", "t3", "phone"]),
  at: Schema.optional(Schema.Number),
});

const CobrowseEnabledInput = Schema.Struct({ enabled: Schema.Boolean });

const CobrowseTargetSchema = Schema.Union([
  Schema.TaggedStruct("Tab", { tabId: Schema.String }),
  Schema.TaggedStruct("Space", { spaceId: Schema.String }),
]);

const CobrowseGrantInput = Schema.Struct({
  guest: Schema.String,
  guestKind: Schema.Literals(["teammate", "teammate-agent"]),
  target: CobrowseTargetSchema,
  mode: Schema.Literals(["read", "act"]),
  classes: Schema.Array(
    Schema.Literals([
      "read",
      "navigate",
      "input",
      "submit",
      "people",
      "money",
      "publish",
      "account",
      "destructive",
    ]),
  ),
  expiresAt: Schema.String,
});

const CobrowseRevokeInput = Schema.Struct({ id: Schema.String });

const CobrowseSessionInput = Schema.Struct({
  grantId: Schema.String,
  /** The one-time secret the owner handed the guest when it made the grant. */
  secret: Schema.String,
});

const CobrowseCloseInput = Schema.Struct({ sessionId: Schema.String });

const CobrowseActionInput = Schema.Struct({
  sessionId: Schema.String,
  operation: Schema.String,
  input: Schema.optional(Schema.Unknown),
});

export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const human = yield* HumanService;
    const cobrowse = yield* CoBrowse;
    const control = yield* AgentControl;

    yield* router.add(
      "GET",
      `${HUMAN_HTTP_PREFIX}/runs`,
      phone("ask-will-read")(
        Effect.gen(function* () {
          const activity = yield* control.activity;
          const waiting = yield* human.pending();
          return json({ runs: phoneRuns(activity, waiting) });
        }),
      ),
    );

    yield* router.add(
      "GET",
      `${HUMAN_HTTP_PREFIX}/pending`,
      phone("ask-will-read")(
        Effect.gen(function* () {
          const asks = yield* human.pending();
          const presence = yield* human.presence();
          return json({ asks, presence });
        }),
      ),
    );

    yield* router.add(
      "GET",
      `${HUMAN_HTTP_PREFIX}/receipts`,
      desktopOnly(
        Effect.gen(function* () {
          const receipts = yield* human.receipts();
          return json({ receipts });
        }),
      ),
    );

    yield* router.add(
      "GET",
      `${HUMAN_HTTP_PREFIX}/events`,
      desktopOnly(
        Effect.succeed(
          HttpServerResponse.stream(
            human.events.pipe(
              Stream.map((event) => `${JSON.stringify({ lane: "human", event })}\n`),
              Stream.merge(Stream.tick(Duration.seconds(15)).pipe(Stream.map(() => "\n")), {
                haltStrategy: "left",
              }),
              Stream.encodeText,
            ),
            {
              contentType: "application/x-ndjson",
              headers: { ...NO_STORE, "x-accel-buffering": "no" },
            },
          ),
        ),
      ),
    );

    yield* router.add(
      "POST",
      `${HUMAN_HTTP_PREFIX}/answer`,
      withBody(HumanAnswer, phone("ask-will-answer"), (body) =>
        human.answer(body).pipe(
          Effect.as(json({ ok: true })),
          Effect.catch((error) => Effect.succeed(failed(String(error)))),
        ),
      ),
    );

    yield* router.add(
      "POST",
      `${HUMAN_HTTP_PREFIX}/presence`,
      withBody(PresenceInput, phone("ask-will-answer"), (body) =>
        human.notePresence(body.device, body.at).pipe(
          Effect.as(json({ ok: true })),
          Effect.catch((error) => Effect.succeed(failed(String(error)))),
        ),
      ),
    );

    yield* router.add(
      "POST",
      `${HUMAN_HTTP_PREFIX}/stop`,
      withBody(HumanStopInput, phone("stop"), (body) =>
        human
          .stopRun({
            runId: body.runId ?? null,
            threadId: body.threadId ?? null,
            leaseId: body.leaseId ?? null,
            all: body.all === true,
          })
          .pipe(
            Effect.map((outcome) => json({ ok: true, ...outcome })),
            Effect.catch((error) => Effect.succeed(failed(String(error)))),
          ),
      ),
    );

    yield* router.add(
      "GET",
      `${HUMAN_HTTP_PREFIX}/cobrowse`,
      desktopOnly(
        Effect.gen(function* () {
          const { session } = yield* RouteSession;
          const owner = ownerOf(session);
          const flag = yield* cobrowse.flag();
          // Only the owner's own grants and sessions are listed, so a guest cannot read the
          // other guests' grants.
          const grants = yield* cobrowse.list(owner);
          const sessions = yield* cobrowse.sessions(owner);
          return json({ enabled: flag.enabled, source: flag.source, grants, sessions });
        }),
      ),
    );

    yield* router.add(
      "POST",
      `${HUMAN_HTTP_PREFIX}/cobrowse/enabled`,
      withBody(CobrowseEnabledInput, desktopOnly, (body) =>
        cobrowse.setEnabled(body.enabled).pipe(
          // The environment wins over the stored setting, so the answer is the state in force.
          Effect.map((flag) => json({ ok: true, enabled: flag.enabled, source: flag.source })),
          Effect.catch((error) => Effect.succeed(failed(String(error)))),
        ),
      ),
    );

    yield* router.add(
      "POST",
      `${HUMAN_HTTP_PREFIX}/cobrowse/grant`,
      withBody(CobrowseGrantInput, desktopOnly, (body, session) =>
        cobrowse
          .grant(
            {
              guest: body.guest,
              guestKind: body.guestKind,
              target: body.target as CoBrowseTarget,
              mode: body.mode,
              classes: body.classes as ReadonlyArray<RiskClass>,
              expiresAt: body.expiresAt,
            },
            ownerOf(session),
          )
          .pipe(
            // The secret is shown once, here, and never again.
            Effect.map((created) => json(created)),
            Effect.catch((error) => Effect.succeed(failed(String(error)))),
          ),
      ),
    );

    yield* router.add(
      "POST",
      `${HUMAN_HTTP_PREFIX}/cobrowse/revoke`,
      withBody(CobrowseRevokeInput, desktopOnly, (body, session) =>
        cobrowse.revoke(body.id as never, ownerOf(session)).pipe(
          Effect.map((grant) =>
            grant === null ? json({ error: "not_found" }, 404) : json({ ok: true, grant }),
          ),
          Effect.catch((error) => Effect.succeed(failed(String(error)))),
        ),
      ),
    );

    yield* router.add(
      "POST",
      `${HUMAN_HTTP_PREFIX}/cobrowse/session`,
      withBody(CobrowseSessionInput, desktopOnly, (body, session) =>
        cobrowse
          .openSession({
            grantId: body.grantId as never,
            secret: body.secret,
            sessionId: session.sessionId,
          })
          .pipe(
            Effect.map((opened) => json(opened)),
            Effect.catch((error) => Effect.succeed(failed(String(error)))),
          ),
      ),
    );

    yield* router.add(
      "POST",
      `${HUMAN_HTTP_PREFIX}/cobrowse/close`,
      withBody(CobrowseCloseInput, desktopOnly, (body, session) =>
        cobrowse
          .closeSession(body.sessionId, session.sessionId)
          .pipe(Effect.map((closed) => json({ ok: closed }))),
      ),
    );

    yield* router.add(
      "POST",
      `${HUMAN_HTTP_PREFIX}/cobrowse/action`,
      withBody(CobrowseActionInput, desktopOnly, (body, session) =>
        guestAction({
          sessionId: body.sessionId,
          actorSessionId: session.sessionId,
          operation: body.operation as never,
          input: body.input ?? null,
        }).pipe(
          Effect.map((outcome) =>
            outcome._tag === "Ran"
              ? json({ ok: true, result: outcome.result })
              : json({ ok: false, reason: outcome.reason, message: outcome.message }, 403),
          ),
        ),
      ),
    );
  }),
);
