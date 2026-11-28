/**
 * `/api/slp-browser/files/*`: the desktop sorter's lookups. `client?origin=` resolves a page
 * origin to a client slug; `clients` lists them for the Move picker.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import { desktopOnly } from "../http/routeAuth.ts";
import { json, queryOf } from "../secrets/http.ts";
import { ClientDirectory, layerClientDirectory } from "./clients.ts";

const FILES_HTTP_PREFIX = "/api/slp-browser/files";

const clientRoute = HttpRouter.add(
  "GET",
  `${FILES_HTTP_PREFIX}/client`,
  desktopOnly(
    Effect.gen(function* () {
      const origin = (yield* queryOf).get("origin");
      if (origin === null) return json({ error: "bad_request" }, 400);
      const dir = yield* ClientDirectory;
      return json({ client: yield* dir.clientForOrigin(origin) });
    }),
  ),
);

const clientsRoute = HttpRouter.add(
  "GET",
  `${FILES_HTTP_PREFIX}/clients`,
  desktopOnly(
    Effect.gen(function* () {
      const dir = yield* ClientDirectory;
      return json({ clients: yield* dir.clients });
    }),
  ),
);

/** Handlers read the directory per request, so it is a request-level service, not a build-time one. */
export const layerRoutes = Layer.mergeAll(clientRoute, clientsRoute).pipe(
  HttpRouter.provideRequest(layerClientDirectory),
);
