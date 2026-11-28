/**
 * The desktop secret broker's wire: the job long poll and result, and the stuck-lock list and
 * unlock. Desktop session only. An unlock needs a single-use gesture token bound to one stuck
 * tab, requested after Will confirms in a native dialog. No tool reaches these routes.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { HttpRouter } from "effect/http";

import { desktopOnly } from "../http/routeAuth.ts";
import { badRequest, json, queryOf, readBody } from "./http.ts";
import { SECRET_JOB_ROUTES, SecretJobResult } from "@t3tools/contracts";
import { SecretJobs } from "./SecretJobs.ts";

const MAX_WAIT_MS = 25_000;

const claimRoute = HttpRouter.add(
  "GET",
  SECRET_JOB_ROUTES.claim,
  desktopOnly(
    Effect.gen(function* () {
      const query = yield* queryOf;
      const wait = Math.min(Math.max(Number(query.get("wait") ?? "0") || 0, 0), MAX_WAIT_MS);
      const jobs = yield* SecretJobs;
      return json({ jobs: yield* jobs.claim(wait) });
    }),
  ),
);

const resultRoute = HttpRouter.add(
  "POST",
  SECRET_JOB_ROUTES.result,
  desktopOnly(
    readBody(SecretJobResult).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? badRequest
          : SecretJobs.pipe(
              Effect.flatMap((jobs) => jobs.complete(body.value)),
              Effect.map((accepted) => json({ accepted })),
            ),
      ),
    ),
  ),
);

const locksRoute = HttpRouter.add(
  "GET",
  SECRET_JOB_ROUTES.locks,
  desktopOnly(SecretJobs.pipe(Effect.map((jobs) => json({ locks: jobs.tabs.locks() })))),
);

const UnlockBeginBody = Schema.Struct({ tabId: Schema.String });
const UnlockBody = Schema.Struct({ tabId: Schema.String, gesture: Schema.String });

const unlockBeginRoute = HttpRouter.add(
  "POST",
  SECRET_JOB_ROUTES.unlockBegin,
  desktopOnly(
    readBody(UnlockBeginBody).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? badRequest
          : SecretJobs.pipe(
              Effect.map((jobs) => {
                const gesture = jobs.tabs.requestUnlock(body.value.tabId);
                return gesture === null ? json({ error: "not_locked" }, 409) : json({ gesture });
              }),
            ),
      ),
    ),
  ),
);

const unlockRoute = HttpRouter.add(
  "POST",
  SECRET_JOB_ROUTES.unlock,
  desktopOnly(
    readBody(UnlockBody).pipe(
      Effect.flatMap((body) =>
        Option.isNone(body)
          ? badRequest
          : SecretJobs.pipe(
              Effect.map((jobs) =>
                json({ unlocked: jobs.tabs.unlock(body.value.tabId, body.value.gesture) }),
              ),
            ),
      ),
    ),
  ),
);

export const layerRoutes = Layer.mergeAll(
  claimRoute,
  resultRoute,
  locksRoute,
  unlockBeginRoute,
  unlockRoute,
);
