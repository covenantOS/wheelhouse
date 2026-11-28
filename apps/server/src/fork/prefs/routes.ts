/** `/api/slp-browser/prefs/*`: the site menu's preferences editor and the human lane's "always for this site". */
import { JsonValue } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter } from "effect/http";

import { desktopOnly } from "../http/routeAuth.ts";
import { badRequest, json, queryOf, readBody } from "../secrets/http.ts";
import { SitePrefs } from "./SitePrefs.ts";

const PREFS_HTTP_PREFIX = "/api/slp-browser/prefs";

const Key = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120));
const OriginText = Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(2_048));

const listRoute = HttpRouter.add(
  "GET",
  PREFS_HTTP_PREFIX,
  desktopOnly(
    Effect.gen(function* () {
      const origin = (yield* queryOf).get("origin");
      const prefs = yield* SitePrefs;
      if (origin === null) return json({ origins: yield* prefs.origins });
      return json({ prefs: yield* prefs.read(origin) });
    }),
  ),
);

const setRoute = HttpRouter.add(
  "POST",
  `${PREFS_HTTP_PREFIX}/set`,
  desktopOnly(
    readBody(Schema.Struct({ origin: OriginText, key: Key, value: JsonValue })).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? badRequest
          : SitePrefs.pipe(
              Effect.flatMap((prefs) =>
                prefs.set(body.value.origin, body.value.key, body.value.value, "will"),
              ),
              Effect.map(() => json({ ok: true })),
            ),
      ),
    ),
  ),
);

const removeRoute = HttpRouter.add(
  "POST",
  `${PREFS_HTTP_PREFIX}/remove`,
  desktopOnly(
    readBody(Schema.Struct({ origin: OriginText, key: Key })).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? badRequest
          : SitePrefs.pipe(
              Effect.flatMap((prefs) => prefs.remove(body.value.origin, body.value.key)),
              Effect.map(() => json({ ok: true })),
            ),
      ),
    ),
  ),
);

const answerRoute = HttpRouter.add(
  "POST",
  `${PREFS_HTTP_PREFIX}/answer`,
  desktopOnly(
    readBody(
      Schema.Struct({ origin: OriginText, key: Key, value: JsonValue, always: Schema.Boolean }),
    ).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? badRequest
          : SitePrefs.pipe(
              Effect.flatMap((prefs) =>
                body.value.always
                  ? prefs
                      .set(body.value.origin, body.value.key, body.value.value, "answer")
                      .pipe(Effect.map(() => ({ count: 1, promoted: true })))
                  : prefs.learn(body.value.origin, body.value.key, body.value.value),
              ),
              Effect.map((result) => json(result)),
            ),
      ),
    ),
  ),
);

export const layerRoutes = Layer.mergeAll(listRoute, setRoute, removeRoute, answerRoute);
