import { FABRIC_HTTP_PREFIX } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { desktopOnly } from "../http/routeAuth.ts";
import { FabricService } from "./FabricService.ts";

const NO_STORE = { "cache-control": "no-store" };

const FABRIC_ROUTES = {
  personas: `${FABRIC_HTTP_PREFIX}/personas`,
  jobs: `${FABRIC_HTTP_PREFIX}/jobs`,
  prelude: `${FABRIC_HTTP_PREFIX}/prelude`,
} as const;

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

/** Read-only: what the command bar's / picker lists, and the fan-outs running or recent. */
export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const service = yield* FabricService;
    yield* router.add(
      "GET",
      FABRIC_ROUTES.personas,
      desktopOnly(
        Effect.sync(() =>
          json(
            service.personas([]).map((entry) => ({
              id: entry.persona.id,
              name: entry.persona.name,
              description: entry.persona.description,
              available: entry.available,
              tools: entry.persona.tools,
              speed: entry.persona.policy.speed,
              maxRiskWithoutAsking: entry.persona.policy.maxRiskWithoutAsking,
              alwaysAsk: entry.persona.policy.alwaysAsk,
            })),
          ),
        ),
      ),
    );
    yield* router.add(
      "GET",
      FABRIC_ROUTES.prelude,
      desktopOnly(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const persona =
            new URL(request.url, "http://localhost").searchParams.get("persona") ?? "default";
          if (service.persona(persona) === undefined)
            return json({ error: "unknown_persona" }, 404);
          const tools = service.knownTools();
          if (tools.length === 0) return json({ error: "tools_not_registered_yet" }, 503);
          const prelude = service.preludeFor(persona, tools);
          if (prelude === undefined) return json({ error: "persona_unavailable" }, 409);
          return json({ persona, hash: prelude.hash, text: prelude.text });
        }),
      ),
    );
    yield* router.add(
      "GET",
      FABRIC_ROUTES.jobs,
      desktopOnly(service.jobs.pipe(Effect.map((jobs) => json(jobs)))),
    );
  }),
);
