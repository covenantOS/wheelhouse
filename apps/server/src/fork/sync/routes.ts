import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { SYNC_HTTP_ROUTES, SyncPullRequest, SyncPushRequest } from "@t3tools/contracts";

import { desktopOnly } from "../http/routeAuth.ts";
import { SyncHub } from "./SyncHub.ts";

const JSON_MAX_BODY_BYTES = 4 * 1024 * 1024;
const NO_STORE = { "cache-control": "no-store" };

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const readBody = Effect.fn("syncRoutes.readBody")(function* <S extends Schema.Top>(schema: S) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > JSON_MAX_BODY_BYTES) return Option.none();
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.option,
  );
});

const pullRoute = HttpRouter.add(
  "POST",
  SYNC_HTTP_ROUTES.pull,
  desktopOnly(
    readBody(SyncPullRequest).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : SyncHub.pipe(
              Effect.flatMap((hub) => hub.pull(body.value)),
              Effect.map((result) => json(result)),
              Effect.catchTags({
                SyncHubError: (error) =>
                  Effect.succeed(json({ error: "hub", message: error.message }, 500)),
              }),
            ),
      ),
    ),
  ),
);

const pushRoute = HttpRouter.add(
  "POST",
  SYNC_HTTP_ROUTES.push,
  desktopOnly(
    readBody(SyncPushRequest).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : SyncHub.pipe(
              Effect.flatMap((hub) => hub.push(body.value)),
              Effect.map((result) => json(result)),
              Effect.catchTags({
                SyncHubError: (error) =>
                  Effect.succeed(json({ error: "hub", message: error.message }, 500)),
              }),
            ),
      ),
    ),
  ),
);

export const layerRoutes = Layer.mergeAll(pullRoute, pushRoute);
