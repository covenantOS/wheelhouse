import {
  APPROVALS_HTTP_PREFIX,
  ApprovalAnswer,
  ApprovalSettings,
  StartModeInput,
  RevokeGrantInput,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { desktopOnly } from "../http/routeAuth.ts";
import { ActionPipeline } from "./ActionPipeline.ts";
import { ApprovalLedger } from "./ApprovalLedger.ts";

const NO_STORE = { "cache-control": "no-store" };
const JSON_MAX_BODY_BYTES = 512 * 1024;

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const readBody = Effect.fn("Approvals.readBody")(function* <S extends Schema.Top>(schema: S) {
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
  handle: (body: S["Type"]) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  desktopOnly(
    Effect.gen(function* () {
      const body = yield* readBody(schema);
      if (Option.isNone(body)) return json({ error: "bad_request" }, 400);
      return yield* handle(body.value);
    }),
  );

const failed = (error: unknown) => {
  const message = error instanceof Error ? error.message : "The approval operation failed.";
  return json({ error: "approval_failed", message }, 409);
};

const RunControl = Schema.Struct({ runKey: Schema.String });
const NextControl = Schema.Struct({
  runKey: Schema.String,
  argsRedacted: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const SpeedControl = Schema.Struct({
  speed: Schema.Literals(["lightning", "quick", "normal", "careful", "step"]),
  runKey: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
  origin: Schema.optional(Schema.String),
});

const eventLines = (ledger: ApprovalLedger["Service"], pipeline: ActionPipeline["Service"]) => {
  const approvals = ledger.events.pipe(Stream.map((event) => ({ lane: "approvals", event })));
  const actions = pipeline.events.pipe(Stream.map((event) => ({ lane: "actions", event })));
  return Stream.merge(approvals, actions).pipe(
    Stream.map((event) => `${JSON.stringify(event)}\n`),
    Stream.merge(Stream.tick(Duration.seconds(15)).pipe(Stream.map(() => "\n")), {
      haltStrategy: "left",
    }),
    Stream.encodeText,
  );
};

export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const ledger = yield* ApprovalLedger;
    const pipeline = yield* ActionPipeline;
    yield* router.add(
      "GET",
      APPROVALS_HTTP_PREFIX,
      desktopOnly(Effect.map(ledger.list, (value) => json(value))),
    );
    yield* router.add(
      "GET",
      `${APPROVALS_HTTP_PREFIX}/events`,
      desktopOnly(
        Effect.succeed(
          HttpServerResponse.stream(eventLines(ledger, pipeline), {
            contentType: "application/x-ndjson",
            headers: { ...NO_STORE, "x-accel-buffering": "no" },
          }),
        ),
      ),
    );
    yield* router.add(
      "GET",
      `${APPROVALS_HTTP_PREFIX}/audit`,
      desktopOnly(
        ledger.decisionAudit().pipe(
          Effect.map((entries) => json({ entries })),
          Effect.catch((error) => Effect.succeed(failed(error))),
        ),
      ),
    );
    yield* router.add(
      "POST",
      `${APPROVALS_HTTP_PREFIX}/answer`,
      withBody(ApprovalAnswer, (body) =>
        ledger.answer(body).pipe(
          Effect.as(json({ ok: true })),
          Effect.catch((error) => Effect.succeed(failed(error))),
        ),
      ),
    );
    yield* router.add(
      "POST",
      `${APPROVALS_HTTP_PREFIX}/modes`,
      withBody(StartModeInput, (body) =>
        ledger.startMode(body).pipe(
          Effect.map((grant) => json(grant)),
          Effect.catch((error) => Effect.succeed(failed(error))),
        ),
      ),
    );
    yield* router.add(
      "POST",
      `${APPROVALS_HTTP_PREFIX}/revoke`,
      withBody(RevokeGrantInput, (body) =>
        ledger.revoke(body.grantId).pipe(
          Effect.as(json({ ok: true })),
          Effect.catch((error) => Effect.succeed(failed(error))),
        ),
      ),
    );
    yield* router.add(
      "POST",
      `${APPROVALS_HTTP_PREFIX}/settings`,
      withBody(ApprovalSettings, (body) =>
        ledger.updateSettings(body).pipe(
          Effect.as(json({ ok: true })),
          Effect.catch((error) => Effect.succeed(failed(error))),
        ),
      ),
    );
    yield* router.add(
      "POST",
      `${APPROVALS_HTTP_PREFIX}/end-all`,
      desktopOnly(
        ledger.endAllWindows.pipe(
          Effect.as(json({ ok: true })),
          Effect.catch((error) => Effect.succeed(failed(error))),
        ),
      ),
    );
    yield* router.add(
      "POST",
      `${APPROVALS_HTTP_PREFIX}/stop`,
      desktopOnly(
        pipeline.stopAll.pipe(
          Effect.map((outcome) => json(outcome)),
          Effect.catch((error) => Effect.succeed(failed(error))),
        ),
      ),
    );
    yield* router.add(
      "POST",
      `${APPROVALS_HTTP_PREFIX}/speed`,
      withBody(SpeedControl, (body) => {
        const scope =
          body.runKey !== undefined
            ? { runKey: body.runKey }
            : body.agent !== undefined
              ? { agent: body.agent }
              : body.origin !== undefined
                ? { origin: body.origin }
                : {};
        return pipeline.setSpeed(scope, body.speed).pipe(Effect.as(json({ ok: true })));
      }),
    );
    for (const [name, control] of [
      ["pause", pipeline.pause],
      ["resume", pipeline.resume],
      ["skip", pipeline.skip],
      ["veto", pipeline.veto],
    ] as const) {
      yield* router.add(
        "POST",
        `${APPROVALS_HTTP_PREFIX}/${name}`,
        withBody(RunControl, (body) => control(body.runKey).pipe(Effect.as(json({ ok: true })))),
      );
    }
    yield* router.add(
      "POST",
      `${APPROVALS_HTTP_PREFIX}/next`,
      withBody(NextControl, (body) =>
        pipeline.next(body.runKey, body.argsRedacted).pipe(Effect.as(json({ ok: true }))),
      ),
    );
  }),
);
