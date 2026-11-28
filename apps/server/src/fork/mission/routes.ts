import { AgentKey, MISSION_HTTP_ROUTES, MissionThumbnailPut } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { desktopOnly } from "../http/routeAuth.ts";
import { MissionFeedView } from "./feedSchema.ts";
import { MissionFeed } from "./MissionFeed.ts";
import { MissionThumbnailRegistry } from "./MissionThumbnailRegistry.ts";

const NO_STORE = { "cache-control": "no-store" };
const HEARTBEAT = Duration.seconds(15);

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const encodeView = Schema.encodeEffect(Schema.fromJsonString(MissionFeedView));
const decodeAgentKey = Schema.decodeOption(AgentKey);
const THUMBNAIL_MAX_BODY_BYTES = 4_100_000;

const readThumbnail = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > THUMBNAIL_MAX_BODY_BYTES) {
    return Option.none();
  }
  return yield* request.json.pipe(
    Effect.provideService(
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(THUMBNAIL_MAX_BODY_BYTES),
    ),
    Effect.flatMap(Schema.decodeUnknownEffect(MissionThumbnailPut)),
    Effect.option,
  );
});

export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const feed = yield* MissionFeed;
    const thumbnails = yield* Effect.serviceOption(MissionThumbnailRegistry);
    yield* router.add(
      "GET",
      MISSION_HTTP_ROUTES.feed,
      desktopOnly(
        feed.current.pipe(
          Effect.flatMap(encodeView),
          Effect.map((body) =>
            HttpServerResponse.text(body, { contentType: "application/json", headers: NO_STORE }),
          ),
          Effect.orElseSucceed(() => json({ error: "encode_failed" }, 500)),
        ),
      ),
    );
    yield* router.add(
      "POST",
      MISSION_HTTP_ROUTES.thumbByAgent,
      desktopOnly(
        readThumbnail.pipe(
          Effect.flatMap((body) =>
            Option.isNone(body)
              ? Effect.succeed(json({ error: "bad_request" }, 400))
              : Effect.gen(function* () {
                  const params = yield* HttpRouter.params;
                  const agent = decodeAgentKey(decodeURIComponent(params.agent ?? ""));
                  if (Option.isNone(agent)) return json({ error: "bad_agent" }, 400);
                  if (Option.isNone(thumbnails)) return json({ error: "unavailable" }, 503);
                  yield* thumbnails.value.put(agent.value, body.value.imageDataUrl);
                  return json({ saved: true }, 201);
                }),
          ),
        ),
      ),
    );
    yield* router.add(
      "GET",
      MISSION_HTTP_ROUTES.thumbByAgent,
      desktopOnly(
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const agent = decodeAgentKey(decodeURIComponent(params.agent ?? ""));
          if (Option.isNone(agent)) return json({ error: "bad_agent" }, 400);
          if (Option.isNone(thumbnails)) return json({ error: "thumbnail_not_found" }, 404);
          const imageDataUrl = yield* thumbnails.value.get(agent.value);
          return imageDataUrl === null
            ? json({ error: "thumbnail_not_found" }, 404)
            : json({ imageDataUrl });
        }),
      ),
    );
    yield* router.add(
      "GET",
      MISSION_HTTP_ROUTES.events,
      desktopOnly(
        Effect.sync(() => {
          const lines = feed.changes.pipe(
            Stream.mapEffect((view) =>
              encodeView(view).pipe(
                Effect.map((line) => [`${line}\n`]),
                Effect.orElseSucceed(() => []),
              ),
            ),
            Stream.flattenIterable,
          );
          const heartbeat = Stream.tick(HEARTBEAT).pipe(Stream.map(() => "\n"));
          return HttpServerResponse.stream(
            lines.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }), Stream.encodeText),
            {
              contentType: "application/x-ndjson",
              headers: { "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
            },
          );
        }),
      ),
    );
  }),
);
