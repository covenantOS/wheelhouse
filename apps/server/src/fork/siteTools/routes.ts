/**
 * `POST/GET /api/slp-browser/site-tools/*`: the desktop tap's wire (capture set, salt, approved
 * words, probe, samples) and Will's review (teach, name words, mark reads, disclosure, risk). Only
 * the desktop's own bearer session reaches them: agents and paired clients never approve anything.
 */
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { SITE_TOOLS_HTTP_PREFIX } from "@t3tools/contracts";

import { desktopOnly } from "../http/routeAuth.ts";
import { DisclosureField } from "./outputPolicy.ts";
import { CapturedBatch } from "./samples.ts";
import { SiteTools } from "./SiteTools.ts";

const JSON_MAX_BODY_BYTES = 8 * 1024 * 1024;
const NO_STORE = { "cache-control": "no-store" };

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const readBody = Effect.fn("readBody")(function* <S extends Schema.Top>(schema: S) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > JSON_MAX_BODY_BYTES) return Option.none();
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.option,
  );
});

const samplesRoute = HttpRouter.add(
  "POST",
  `${SITE_TOOLS_HTTP_PREFIX}/samples`,
  desktopOnly(
    readBody(CapturedBatch).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : SiteTools.pipe(
              Effect.flatMap((tools) => tools.ingestBatch(body.value)),
              Effect.map((result) => json(result)),
              Effect.catch((error) =>
                Effect.succeed(json({ error: "ingest", message: String(error) }, 500)),
              ),
            ),
      ),
    ),
  ),
);

const captureRoute = HttpRouter.add(
  "GET",
  `${SITE_TOOLS_HTTP_PREFIX}/capture`,
  desktopOnly(
    SiteTools.pipe(
      Effect.flatMap((tools) => Effect.zip(tools.captureOrigins, tools.tapConfig)),
      Effect.map(([taught, config]) =>
        json({ origins: [...taught], salt: config.salt, structural: config.structural }),
      ),
      Effect.catch((error) =>
        Effect.succeed(json({ error: "capture", message: String(error) }, 500)),
      ),
    ),
  ),
);

const TeachBody = Schema.Struct({
  origin: Schema.String,
  enabled: Schema.Boolean,
});

const teachRouteReal = HttpRouter.add(
  "POST",
  `${SITE_TOOLS_HTTP_PREFIX}/teach`,
  desktopOnly(
    readBody(TeachBody).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : SiteTools.pipe(
              Effect.flatMap((tools) => tools.setTaught(body.value.origin, body.value.enabled)),
              Effect.map(() => json({ ok: true })),
              Effect.catch((error) =>
                Effect.succeed(json({ error: "teach", message: String(error) }, 500)),
              ),
            ),
      ),
    ),
  ),
);

const RiskBody = Schema.Struct({
  endpointId: Schema.String,
  risk: Schema.String,
});

const overrideRoute = HttpRouter.add(
  "POST",
  `${SITE_TOOLS_HTTP_PREFIX}/override-risk`,
  desktopOnly(
    readBody(RiskBody).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : SiteTools.pipe(
              Effect.flatMap((tools) =>
                tools.overrideRisk(body.value.endpointId as never, body.value.risk as never),
              ),
              Effect.map(() => json({ ok: true })),
              Effect.catch((error) =>
                Effect.succeed(json({ error: "risk", message: String(error) }, 500)),
              ),
            ),
      ),
    ),
  ),
);

const endpointsRoute = HttpRouter.add(
  "GET",
  `${SITE_TOOLS_HTTP_PREFIX}/endpoints`,
  desktopOnly(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "http://localhost");
      const origin = url.searchParams.get("origin") ?? undefined;
      const tools = yield* SiteTools;
      const endpoints = yield* tools.list(origin);
      return json({ endpoints });
    }).pipe(
      Effect.catch((error) => Effect.succeed(json({ error: "list", message: String(error) }, 500))),
    ),
  ),
);

const exportRoute = HttpRouter.add(
  "GET",
  `${SITE_TOOLS_HTTP_PREFIX}/export`,
  desktopOnly(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "http://localhost");
      const origin = url.searchParams.get("origin") ?? undefined;
      const tools = yield* SiteTools;
      return json({ rows: yield* tools.keystoneRows(origin) });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(json({ error: "export", message: String(error) }, 500)),
      ),
    ),
  ),
);

const postRoute = <S extends Schema.Top, E, R>(
  path: string,
  schema: S,
  run: (
    tools: SiteTools["Service"],
    body: S["Type"],
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  HttpRouter.add(
    "POST",
    `${SITE_TOOLS_HTTP_PREFIX}/${path}`,
    desktopOnly(
      readBody(schema).pipe(
        Effect.flatMap((body) =>
          Option.isNone(body)
            ? Effect.succeed(json({ error: "bad_request" }, 400))
            : SiteTools.pipe(Effect.flatMap((tools) => run(tools, body.value as S["Type"]))),
        ),
        Effect.catch((error) => Effect.succeed(json({ error: path, message: String(error) }, 500))),
      ),
    ),
  );

const NameWordBody = Schema.Struct({
  origin: Schema.String.check(Schema.isMaxLength(512)),
  placeholder: Schema.String.check(Schema.isMaxLength(16)),
  word: Schema.String.check(Schema.isMaxLength(128)),
});

const nameWordRoute = postRoute("name-word", NameWordBody, (tools, body) =>
  tools
    .nameWord(body.origin, body.placeholder, body.word)
    .pipe(Effect.map((result) => json(result))),
);

const MarkReadBody = Schema.Struct({
  endpointId: Schema.String.check(Schema.isMaxLength(128)),
  marked: Schema.Boolean,
});

const markReadRoute = postRoute("mark-read", MarkReadBody, (tools, body) =>
  tools.markRead(body.endpointId as never, body.marked).pipe(Effect.map((ok) => json({ ok }))),
);

const DisclosureBody = Schema.Struct({
  endpointId: Schema.String.check(Schema.isMaxLength(128)),
  fields: Schema.NullOr(Schema.Array(DisclosureField).check(Schema.isMaxLength(256))),
});

const disclosureRoute = postRoute("disclosure", DisclosureBody, (tools, body) =>
  tools
    .setDisclosure(body.endpointId as never, body.fields)
    .pipe(Effect.map((result) => json(result))),
);

const reviewRoute = HttpRouter.add(
  "GET",
  `${SITE_TOOLS_HTTP_PREFIX}/review`,
  desktopOnly(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const origin = new URL(request.url, "http://localhost").searchParams.get("origin");
      if (origin === null) return json({ error: "bad_request" }, 400);
      const tools = yield* SiteTools;
      return json({ endpoints: yield* tools.review(origin) });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(json({ error: "review", message: String(error) }, 500)),
      ),
    ),
  ),
);

const scriptsRoute = HttpRouter.add(
  "GET",
  `${SITE_TOOLS_HTTP_PREFIX}/scripts`,
  desktopOnly(Effect.map(SiteTools, (tools) => json({ probe: tools.probeSource }))),
);

export const layerRoutes = Layer.mergeAll(
  samplesRoute,
  captureRoute,
  teachRouteReal,
  overrideRoute,
  endpointsRoute,
  exportRoute,
  scriptsRoute,
  nameWordRoute,
  markReadRoute,
  reviewRoute,
  disclosureRoute,
);
