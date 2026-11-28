import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { NativeHost, layer as hostLayer } from "./NativeHost.ts";
import { layerRoutes } from "./routes.ts";
import { NATIVE_ROUTES } from "./wire.ts";

const DESKTOP_SEED = "desktop-bootstrap-seed-token-that-is-long-enough";
const metadata = { deviceType: "desktop" } as const;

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
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-native-routes-" })));

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const harness = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const hostContext = yield* Layer.build(hostLayer);
  const host = Context.get(hostContext, NativeHost);
  const { handler, dispose } = HttpRouter.toWebHandler(layerRoutes, { disableLogger: true });
  yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
  const requestContext = hostContext.pipe(Context.add(EnvironmentAuth.EnvironmentAuth, auth));
  const call = (
    method: "GET" | "POST",
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request(`http://127.0.0.1${path}`, {
          method,
          headers: { "content-type": "application/json", ...headers },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        requestContext,
      );
      const text = await response.text();
      return {
        status: response.status,
        body: text === "" ? null : (JSON.parse(text) as Record<string, unknown>),
      };
    });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const desktop = yield* auth.exchangeBootstrapCredentialForAccessToken(
    DESKTOP_SEED,
    undefined,
    metadata,
  );
  const pairing = yield* auth.issuePairingCredential();
  const paired = yield* auth.exchangeBootstrapCredentialForAccessToken(
    pairing.credential,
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
  return {
    host,
    call,
    desktop: bearer(desktop.access_token),
    others: {
      paired: bearer(paired.access_token),
      connect: bearer(connect.token),
      mcp: bearer(mcp.token),
    },
  };
});

const provide = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    EnvironmentAuth.EnvironmentAuth | SessionStore.SessionStore | Scope.Scope
  >,
) =>
  effect.pipe(Effect.scoped, Effect.provide(Layer.merge(layerEnvironmentAuth, NodeCrypto.layer)));

it.live("only the desktop's own session reaches the native wire", () =>
  provide(
    Effect.gen(function* () {
      const kit = yield* harness;
      for (const [name, headers] of Object.entries(kit.others)) {
        for (const [method, path, body] of [
          ["GET", `${NATIVE_ROUTES.commands}?wait=0`, undefined],
          ["POST", NATIVE_ROUTES.result, { id: "x", ok: true }],
          ["POST", NATIVE_ROUTES.report, { kind: "input" }],
        ] as const) {
          const refused = yield* kit.call(method, path, headers, body);
          expect({ name, path, refused: refused.status === 401 || refused.status === 403 }).toEqual(
            {
              name,
              path,
              refused: true,
            },
          );
        }
      }
      expect((yield* kit.call("GET", `${NATIVE_ROUTES.commands}?wait=0`, {})).status).toBe(401);
      expect(yield* kit.host.paused).toBe(false);
      expect((yield* kit.call("GET", `${NATIVE_ROUTES.commands}?wait=0`, kit.desktop)).status).toBe(
        200,
      );
    }),
  ),
);

it.live("a command crosses the wire: queued by the server, polled, answered and settled", () =>
  provide(
    Effect.gen(function* () {
      const kit = yield* harness;
      const hello = yield* kit.call("POST", NATIVE_ROUTES.report, kit.desktop, {
        kind: "hello",
        host: "PC",
        platform: "win32",
      });
      expect(hello.status).toBe(200);
      const dispatched = yield* Effect.forkDetach(kit.host.dispatch({ op: "windows" }));
      const polled = yield* kit.call("GET", `${NATIVE_ROUTES.commands}?wait=2000`, kit.desktop);
      const command = polled.body?.["command"] as { id: string; payload: unknown };
      expect(command.payload).toEqual({ op: "windows" });
      const settled = yield* kit.call("POST", NATIVE_ROUTES.result, kit.desktop, {
        id: command.id,
        ok: true,
        result: [],
      });
      expect(settled.status).toBe(200);
      expect(yield* Fiber.join(dispatched)).toEqual([]);
    }),
  ),
);

it.live("human input and Take over reports reach the host; malformed bodies are rejected", () =>
  provide(
    Effect.gen(function* () {
      const kit = yield* harness;
      yield* kit.call("POST", NATIVE_ROUTES.report, kit.desktop, { kind: "input" });
      expect(yield* kit.host.paused).toBe(true);
      yield* kit.call("POST", NATIVE_ROUTES.report, kit.desktop, { kind: "resume" });
      expect(yield* kit.host.paused).toBe(false);
      expect(
        (yield* kit.call("POST", NATIVE_ROUTES.report, kit.desktop, { kind: "nonsense" })).status,
      ).toBe(400);
      expect(
        (yield* kit.call("POST", NATIVE_ROUTES.result, kit.desktop, { ok: true })).status,
      ).toBe(400);
    }),
  ),
);
