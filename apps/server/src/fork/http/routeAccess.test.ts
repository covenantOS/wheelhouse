import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { ApprovalLedger } from "../actions/ApprovalLedger.ts";
import { ActionPipeline } from "../actions/ActionPipeline.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import { AgentIdentities } from "../browser/agents/identities.ts";
import { FabricService } from "../fabric/FabricService.ts";
import { CoBrowse } from "../human/CoBrowse.ts";
import { HumanService } from "../human/HumanService.ts";
import * as BrowserRoutes from "../browser/routes.ts";
import { MissionFeed } from "../mission/MissionFeed.ts";
import * as Wave2 from "../wave2.ts";
import { NON_DESKTOP_ROUTES, type NonDesktopSession } from "./routeAllowlist.ts";

const DESKTOP_SEED = "desktop-bootstrap-seed-token-that-is-long-enough";
const metadata = { deviceType: "desktop" } as const;
const REFUSALS = new Set(["unauthorized", "bearer_required", "desktop_required", "scope_required"]);

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "desktop",
      host: "0.0.0.0",
      desktopBootstrapToken: DESKTOP_SEED,
    } satisfies ServerConfig.ServerConfig["Service"];
  }),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-fork-route-access-" })));

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly handler: unknown;
}

const recordingRouter = (recorded: Array<Recorded>) => {
  const router = {
    prefixed: () => router,
    add: (method: string, path: unknown, handler: unknown) =>
      Effect.sync(() => {
        recorded.push({ method, path: String(path), handler });
      }),
    addAll: () => Effect.void,
    addGlobalMiddleware: () => Effect.void,
    asHttpEffect: () => Effect.die("unused"),
  };
  return router;
};

const STREAM_PROPERTIES = new Set(["events", "changes", "desktopEvents"]);

const effectLike = () => {
  const effect = Effect.succeed({});
  const callable = () => effect;
  Object.setPrototypeOf(callable, effect);
  return callable;
};

const stubService = <I, S>(key: Context.Key<I, S>) =>
  Layer.succeed(
    key,
    new Proxy(
      {},
      {
        get: (_target, property) =>
          typeof property === "string" && STREAM_PROPERTIES.has(property)
            ? Stream.empty
            : effectLike(),
      },
    ) as S,
  );

const layerStubs = Layer.mergeAll(
  stubService(AgentControl),
  stubService(AgentIdentities),
  stubService(MissionFeed),
  stubService(ApprovalLedger),
  stubService(ActionPipeline),
  stubService(HumanService),
  stubService(CoBrowse),
  stubService(FabricService),
  Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed("environment-route-access"),
    getDescriptor: Effect.die("unused"),
  } as never),
);

type SessionKind = "desktop" | NonDesktopSession | "paired-ticket";

interface Probe {
  readonly headers: Readonly<Record<string, string>>;
  readonly query: string;
}

const outcome = (response: Response, body: unknown): "refused" | "admitted" => {
  const code = (body as { error?: unknown } | null)?.error;
  return (response.status === 401 || response.status === 403) &&
    typeof code === "string" &&
    REFUSALS.has(code)
    ? "refused"
    : "admitted";
};

it.live("only the documented routes admit a session other than the desktop's own", () =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;

    const recorded: Array<Recorded> = [];
    yield* Effect.asVoid(
      HttpRouter.toHttpEffect(
        Layer.mergeAll(BrowserRoutes.layer, Wave2.layerRoutes).pipe(
          HttpRouter.provideRequest(layerStubs),
          Layer.provide(layerStubs),
          Layer.provide(Layer.succeed(HttpRouter.HttpRouter, recordingRouter(recorded) as never)),
        ),
      ),
    );

    const desktop = yield* auth.exchangeBootstrapCredentialForAccessToken(
      DESKTOP_SEED,
      undefined,
      metadata,
    );
    const paired = yield* auth.exchangeBootstrapCredentialForAccessToken(
      (yield* auth.issuePairingCredential()).credential,
      undefined,
      metadata,
    );
    const connect = yield* auth.issueSession({
      subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
      label: "Phone",
    });
    const mcp = yield* auth.issueMcpClientSession({
      label: "Claude Code",
      access: "full-access",
      peerLink: false,
      client: metadata,
    });
    const browser = yield* auth.createBrowserSession(
      (yield* auth.issuePairingCredential()).credential,
      metadata,
    );
    const pairedSession = yield* auth.authenticateHttpRequest(
      HttpServerRequest.fromWeb(
        new Request("http://127.0.0.1/", {
          headers: { authorization: `Bearer ${paired.access_token}` },
        }),
      ),
    );
    const ticket = yield* auth.issueWebSocketTicket(pairedSession, { use: "media" });

    const probes: Readonly<Record<SessionKind, Probe>> = {
      desktop: { headers: { authorization: `Bearer ${desktop.access_token}` }, query: "" },
      paired: { headers: { authorization: `Bearer ${paired.access_token}` }, query: "" },
      "paired-ticket": {
        headers: {},
        query: `?wsTicket=${encodeURIComponent(Redacted.value(ticket.ticket))}`,
      },
      connect: { headers: { authorization: `Bearer ${connect.token}` }, query: "" },
      mcp: { headers: { authorization: `Bearer ${mcp.token}` }, query: "" },
      cookie: {
        headers: { cookie: `${sessions.cookieName}=${browser.sessionToken}` },
        query: "",
      },
      anonymous: { headers: {}, query: "" },
    };

    const requestContext = Context.make(EnvironmentAuth.EnvironmentAuth, auth);
    const run = Effect.fn("RouteAccessTest.run")(function* (route: Recorded, kind: SessionKind) {
      const probe = probes[kind];
      const url = `http://127.0.0.1${route.path.replace(/:[A-Za-z]+/g, "x")}${probe.query}`;
      const request = HttpServerRequest.fromWeb(
        new Request(url, {
          method: route.method === "*" ? "GET" : route.method,
          headers: probe.headers,
        }),
      );
      const handler = route.handler as
        | Effect.Effect<HttpServerResponse.HttpServerResponse, never, never>
        | ((
            request: HttpServerRequest.HttpServerRequest,
          ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, never>);
      const effect = typeof handler === "function" ? handler(request) : handler;
      const exit = yield* Effect.exit(
        effect.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, request),
          Effect.provideContext(requestContext),
        ),
      );
      if (exit._tag !== "Success") return "admitted" as const;
      const web = HttpServerResponse.toWeb(exit.value);
      const body =
        web.status === 401 || web.status === 403
          ? yield* Effect.promise(() => web.json().catch(() => null))
          : null;
      return outcome(web, body);
    });

    expect(recorded.length).toBeGreaterThan(30);
    const keys = recorded.map((route) => `${route.method} ${route.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of NON_DESKTOP_ROUTES) {
      expect(keys, `${entry.method} ${entry.path} is allowlisted but not registered`).toContain(
        `${entry.method} ${entry.path}`,
      );
    }

    const kinds: ReadonlyArray<SessionKind> = [
      "desktop",
      "paired",
      "paired-ticket",
      "connect",
      "mcp",
      "cookie",
      "anonymous",
    ];
    const table: Array<{ route: string; kind: SessionKind; got: string; want: string }> = [];
    for (const route of recorded) {
      const allowed = NON_DESKTOP_ROUTES.find(
        (entry) => entry.method === route.method && entry.path === route.path,
      );
      for (const kind of kinds) {
        const want =
          kind === "desktop"
            ? "admitted"
            : (allowed?.sessions ?? []).includes(kind === "paired-ticket" ? "paired" : kind)
              ? "admitted"
              : "refused";
        const got = yield* run(route, kind);
        if (got !== want) table.push({ route: `${route.method} ${route.path}`, kind, got, want });
      }
    }
    expect(table).toEqual([]);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(layerEnvironmentAuth, NodeServices.layer, FetchHttpClient.layer)),
  ),
);
