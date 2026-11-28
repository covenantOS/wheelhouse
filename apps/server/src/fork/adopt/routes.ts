import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter } from "effect/http";

import { desktopOnly } from "../http/routeAuth.ts";
import { badRequest, json, readBody } from "../secrets/http.ts";
import { AdoptError, AdoptT3 } from "./AdoptT3.ts";

const ADOPT_HTTP_PREFIX = "/api/slp-browser/adopt";

const Body = Schema.Struct({
  sourcePath: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_024)),
  ),
  overwrite: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMaxLength(256)),
  ),
});

const failed = (error: AdoptError) =>
  Effect.succeed(
    json(
      { error: error.reason, message: error.detail },
      error.reason === "write-failed" ? 500 : 400,
    ),
  );

const statusRoute = HttpRouter.add(
  "GET",
  `${ADOPT_HTTP_PREFIX}/status`,
  desktopOnly(
    Effect.gen(function* () {
      const adopt = yield* AdoptT3;
      return json(yield* adopt.status);
    }),
  ),
);

const previewRoute = HttpRouter.add(
  "POST",
  `${ADOPT_HTTP_PREFIX}/preview`,
  desktopOnly(
    readBody(Body).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? badRequest
          : AdoptT3.pipe(
              Effect.flatMap((adopt) => adopt.preview(body.value)),
              Effect.map((result) => json(result)),
              Effect.catchTags({ AdoptError: failed }),
            ),
      ),
    ),
  ),
);

const applyRoute = HttpRouter.add(
  "POST",
  `${ADOPT_HTTP_PREFIX}/apply`,
  desktopOnly(
    readBody(Body).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? badRequest
          : AdoptT3.pipe(
              Effect.flatMap((adopt) => adopt.apply(body.value)),
              Effect.map((result) => json(result)),
              Effect.catchTags({ AdoptError: failed }),
            ),
      ),
    ),
  ),
);

const dismissRoute = HttpRouter.add(
  "POST",
  `${ADOPT_HTTP_PREFIX}/dismiss`,
  desktopOnly(
    Effect.gen(function* () {
      const adopt = yield* AdoptT3;
      yield* adopt.dismiss;
      return json({ ok: true });
    }),
  ),
);

export const layerRoutes = Layer.mergeAll(statusRoute, previewRoute, applyRoute, dismissRoute);
