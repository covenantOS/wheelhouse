/**
 * Who may call the fork's `/api/slp-browser/*` routes: the desktop app's own bearer session
 * (`desktop-bootstrap`) unless a route names `PhoneAccess` for a paired phone's Ask Will and Stop.
 * enforcement: `routeAccess.test.ts`.
 */
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";

/** The subject of the session the desktop app exchanges its launch secret for. */
export const DESKTOP_SUBJECT = "desktop-bootstrap";

/** The subject of a session a pairing credential was exchanged for (a paired phone or device). */
export const PAIRED_DEVICE_SUBJECT = "one-time-token";

/**
 * What a paired phone may do on the human API. `ask-will-read` lists the open asks and the runs
 * Stop can end; `ask-will-answer` answers an ask and reports presence; `stop` ends a run.
 */
export type PhoneAccess = "ask-will-read" | "ask-will-answer" | "stop";

export interface SessionFacts {
  readonly method: string;
  readonly subject: string;
  readonly scopes: ReadonlyArray<string>;
}

export type RouteRefusal =
  | { readonly error: "bearer_required" }
  | { readonly error: "desktop_required" }
  | { readonly error: "scope_required"; readonly scope: AuthEnvironmentScope };

export interface RoutePolicy {
  readonly pairedPhone: boolean;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}

const DESKTOP: RoutePolicy = { pairedPhone: false, scopes: [AuthPreviewOperateScope] };
const DESKTOP_ADMIN: RoutePolicy = {
  pairedPhone: false,
  scopes: [AuthPreviewOperateScope, AuthAccessWriteScope],
};

const PHONE_POLICIES: Readonly<Record<PhoneAccess, RoutePolicy>> = {
  "ask-will-read": { pairedPhone: true, scopes: [AuthPreviewOperateScope] },
  "ask-will-answer": {
    pairedPhone: true,
    scopes: [AuthPreviewOperateScope, AuthOrchestrationOperateScope],
  },
  stop: { pairedPhone: true, scopes: [AuthPreviewOperateScope, AuthOrchestrationOperateScope] },
};

export const sessionRefusal = (session: SessionFacts, policy: RoutePolicy): RouteRefusal | null => {
  if (session.method === "browser-session-cookie") return { error: "bearer_required" };
  const permitted =
    session.subject === DESKTOP_SUBJECT ||
    (policy.pairedPhone && session.subject === PAIRED_DEVICE_SUBJECT);
  if (!permitted) return { error: "desktop_required" };
  const missing = policy.scopes.find((scope) => !session.scopes.includes(scope));
  return missing === undefined ? null : { error: "scope_required", scope: missing };
};

/** The session behind the request once its route's policy passed. */
export class RouteSession extends Context.Reference<{
  readonly session: EnvironmentAuth.AuthenticatedSession;
}>("t3/fork/http/RouteSession", {
  defaultValue: () => ({
    session: {
      sessionId: "no-session" as EnvironmentAuth.AuthenticatedSession["sessionId"],
      subject: "no-session",
      method: "bearer-access-token",
      scopes: [],
    },
  }),
}) {}

const NO_STORE = { "cache-control": "no-store" };

const refuse = (body: Record<string, unknown>, status: 401 | 403) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const resolveSession = Effect.fn("ForkRouteAuth.resolveSession")(function* (mediaTicket: boolean) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const direct = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (Option.isSome(direct)) return direct.value;
  if (!mediaTicket) return null;
  const ticket = yield* auth.authenticateWebSocketUpgrade(request, "media").pipe(Effect.option);
  return Option.getOrNull(ticket);
});

const guarded = <E, R>(
  policy: RoutePolicy,
  run: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  R | HttpServerRequest.HttpServerRequest | EnvironmentAuth.EnvironmentAuth
> =>
  resolveSession(policy.pairedPhone).pipe(
    Effect.flatMap((session) => {
      if (session === null) return Effect.succeed(refuse({ error: "unauthorized" }, 401));
      const refusal = sessionRefusal(session, policy);
      if (refusal !== null) return Effect.succeed(refuse(refusal, 403));
      return run.pipe(Effect.provideService(RouteSession, { session }));
    }),
  );

/** The default: only the desktop app's own bearer session, holding `preview:operate`. */
export const desktopOnly = <E, R>(
  run: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => guarded(DESKTOP, run);

/** Desktop only, and the session must also hold `access:write`, the scope that approves clients. */
export const desktopAdminOnly = <E, R>(
  run: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => guarded(DESKTOP_ADMIN, run);

/** The desktop, or a paired phone for the one Ask Will or Stop endpoint named by `access`. */
export const desktopOrPairedPhone = <E, R>(
  access: PhoneAccess,
  run: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => guarded(PHONE_POLICIES[access], run);
