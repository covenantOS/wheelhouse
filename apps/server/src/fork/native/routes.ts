/**
 * `GET/POST /api/slp-browser/native/*`, the Windows desktop's wire: long-poll for commands,
 * post results, push reports. Same desktop-bearer auth as every other host route.
 */
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { desktopOnly } from "../http/routeAuth.ts";
import { NativeHost } from "./NativeHost.ts";
import { NativeCommandResult, NativeReport, NATIVE_ROUTES } from "./wire.ts";

const JSON_MAX_BODY_BYTES = 8 * 1024 * 1024;
const NO_STORE = { "cache-control": "no-store" };

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const readBody = Effect.fn("native.readBody")(function* <S extends Schema.Top>(schema: S) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > JSON_MAX_BODY_BYTES) return Option.none();
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.option,
  );
});

const commandsRoute = HttpRouter.add(
  "GET",
  NATIVE_ROUTES.commands,
  desktopOnly(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const wait = Number(new URL(request.url, "http://x").searchParams.get("wait") ?? "25000");
      const host = yield* NativeHost;
      const command = yield* host.take(Number.isFinite(wait) ? wait : 25_000);
      return json({ command });
    }),
  ),
);

const resultRoute = HttpRouter.add(
  "POST",
  NATIVE_ROUTES.result,
  desktopOnly(
    readBody(NativeCommandResult).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : NativeHost.pipe(
              Effect.flatMap((host) => host.settle(body.value)),
              Effect.map(() => json({ ok: true })),
            ),
      ),
    ),
  ),
);

const reportRoute = HttpRouter.add(
  "POST",
  NATIVE_ROUTES.report,
  desktopOnly(
    readBody(NativeReport).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : NativeHost.pipe(
              Effect.flatMap((host) => host.report(body.value)),
              Effect.map(() => json({ ok: true })),
            ),
      ),
    ),
  ),
);

export const layerRoutes = Layer.mergeAll(commandsRoute, resultRoute, reportRoute);
