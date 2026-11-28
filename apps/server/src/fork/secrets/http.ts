/**
 * Body and response helpers for the lane's HTTP surface (the desktop broker, the settings area
 * and the files sorter). Who may call a route lives in `../http/routeAuth.ts`.
 */
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

const JSON_MAX_BODY_BYTES = 4 * 1024 * 1024;
const NO_STORE = { "cache-control": "no-store" };

export const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

export const readBody = Effect.fn("lane14.readBody")(function* <S extends Schema.Top>(schema: S) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > JSON_MAX_BODY_BYTES) return Option.none();
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.option,
  );
});

export const queryOf = Effect.map(
  HttpServerRequest.HttpServerRequest,
  (request) => new URL(request.url, "http://localhost").searchParams,
);

export const badRequest = Effect.succeed(json({ error: "bad_request" }, 400));
