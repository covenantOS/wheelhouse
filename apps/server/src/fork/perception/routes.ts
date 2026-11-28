/**
 * `POST/GET /api/slp-browser/perception/*` — the desktop perception tap's wire: push DOM/dialog/
 * navigation/download events into the event hub, pull the DOM-subscription set and the observer
 * script to install. Only the desktop's own bearer session, like the site-tools routes.
 */
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { PERCEPTION_HTTP_PREFIX, JsonValue } from "@t3tools/contracts";

import { desktopOnly } from "../http/routeAuth.ts";
import { buildPageMap, type PageExtract } from "./buildMap.ts";
import { EventHub } from "./EventHub.ts";
import { Perception } from "./Perception.ts";
import { SiteTools } from "../siteTools/SiteTools.ts";
import { DOM_OBSERVER_SOURCE, PAGE_EXTRACT_SOURCE } from "./pageScript.ts";

const JSON_MAX_BODY_BYTES = 4 * 1024 * 1024;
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

const PushedEvent = Schema.Struct({
  kind: Schema.Literals([
    "dom",
    "network",
    "formError",
    "download",
    "dialog",
    "navigation",
    "appEvent",
    "mail",
  ]),
  tabId: Schema.NullOr(Schema.String),
  subscriptionId: Schema.NullOr(Schema.String),
  detail: JsonValue,
});
const EventsBody = Schema.Struct({ events: Schema.Array(PushedEvent) });

const eventsRoute = HttpRouter.add(
  "POST",
  `${PERCEPTION_HTTP_PREFIX}/events`,
  desktopOnly(
    readBody(EventsBody).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : EventHub.pipe(
              Effect.flatMap((hub) =>
                Effect.forEach(body.value.events, (event) =>
                  hub.fire({
                    subscriptionId: event.subscriptionId as never,
                    kind: event.kind,
                    tabId: event.tabId,
                    detail: event.detail,
                  }),
                ),
              ),
              Effect.map((counts) => json({ fired: counts.reduce((a, b) => a + b, 0) })),
            ),
      ),
    ),
  ),
);

/** The sets the desktop installs/pins: `subscriptions` for the observer, `network` for capture. */
const subscriptionsRoute = HttpRouter.add(
  "GET",
  `${PERCEPTION_HTTP_PREFIX}/subscriptions`,
  desktopOnly(
    EventHub.pipe(
      Effect.flatMap((hub) => Effect.all([hub.domSubscriptions, hub.networkSubscriptions])),
      Effect.map(([dom, network]) =>
        json({
          subscriptions: dom.map((sub) => ({ id: sub.id, source: sub.source })),
          network: network.map((sub) => ({ id: sub.id, source: sub.source })),
        }),
      ),
    ),
  ),
);

const scriptsRoute = HttpRouter.add(
  "GET",
  `${PERCEPTION_HTTP_PREFIX}/scripts`,
  desktopOnly(
    Effect.succeed(json({ observer: DOM_OBSERVER_SOURCE, extract: PAGE_EXTRACT_SOURCE })),
  ),
);

/**
 * The desktop runs the extract script in its own guest and posts the result; the server builds,
 * caches and returns the `PageMap` (no AX tree on this path — actions come back empty).
 */
const MapMaterial = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
  extract: JsonValue,
});

const mapMaterialRoute = HttpRouter.add(
  "POST",
  `${PERCEPTION_HTTP_PREFIX}/map-material`,
  desktopOnly(
    readBody(MapMaterial).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? Effect.succeed(json({ error: "bad_request" }, 400))
          : Effect.gen(function* () {
              const perception = yield* Perception;
              const siteTools = yield* SiteTools;
              const extract = body.value.extract as PageExtract;
              const origin = body.value.url.startsWith("http")
                ? new URL(body.value.url).origin
                : null;
              const endpoints =
                origin === null
                  ? []
                  : yield* siteTools.list(origin).pipe(Effect.orElseSucceed(() => []));
              const map = buildPageMap({
                url: body.value.url,
                title: body.value.title,
                accessibilityTree: "",
                extract,
                siteToolIds: endpoints.map((endpoint) => endpoint.id as string),
                manualExcerpt: null,
                builtAt: DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis)),
              });
              yield* perception.store.putMap(map).pipe(Effect.ignore);
              return json(map);
            }),
      ),
    ),
  ),
);

export const layerRoutes = Layer.mergeAll(
  eventsRoute,
  subscriptionsRoute,
  scriptsRoute,
  mapMaterialRoute,
);
