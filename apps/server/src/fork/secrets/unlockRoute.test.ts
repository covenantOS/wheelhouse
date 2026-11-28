import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { SECRET_JOB_ROUTES } from "@t3tools/contracts";
import { layerRoutes } from "./routes.ts";
import { make, SecretJobs } from "./SecretJobs.ts";

const DESKTOP_SEED = "desktop-bootstrap-seed-token-that-is-long-enough";
const TAB = "tab_stuck";
const OTHER_TAB = "tab_fine";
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
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-secrets-unlock-" })));

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const stuckJobs = (clock: { now: number }) => {
  const jobs = make({
    probeTimeoutMs: 5,
    now: () => clock.now,
    sleep: async () => {},
  });
  return jobs;
};

const makeStuck = async (jobs: ReturnType<typeof make>, clock: { now: number }, tab: string) => {
  jobs.tabs.beginFill(tab)(true);
  await jobs.tabs.admit(tab, "evaluate", { expression: "1" }).catch(() => undefined);
  clock.now += 2_000;
  await jobs.tabs.admit(tab, "evaluate", { expression: "1" }).catch(() => undefined);
};

const harness = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const clock = { now: 1_000_000 };
  const jobs = stuckJobs(clock);
  yield* Effect.promise(() => makeStuck(jobs, clock, TAB));
  jobs.tabs.beginFill(OTHER_TAB)(true);
  const context = Context.make(SecretJobs, SecretJobs.of(jobs));
  const { handler, dispose } = HttpRouter.toWebHandler(layerRoutes, { disableLogger: true });
  yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
  const random = yield* SecureRandom.SecureRandom;
  const requestContext = context.pipe(
    Context.add(SecureRandom.SecureRandom, random),
    Context.add(EnvironmentAuth.EnvironmentAuth, auth),
  );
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
        body: (() => {
          try {
            return JSON.parse(text);
          } catch {
            return null;
          }
        })() as never,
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
  const sessions = yield* SessionStore.SessionStore;
  const cookiePairing = yield* auth.issuePairingCredential();
  const exchanged = yield* auth.createBrowserSession(cookiePairing.credential, metadata);
  yield* auth.authenticateHttpRequest(
    HttpServerRequest.fromWeb(
      new Request("http://127.0.0.1/", {
        headers: { cookie: `${sessions.cookieName}=${exchanged.sessionToken}` },
      }),
    ),
  );
  return {
    jobs,
    clock,
    call,
    desktop: bearer(desktop.access_token),
    others: {
      paired: bearer(paired.access_token),
      connect: bearer(connect.token),
      mcp: bearer(mcp.token),
      cookie: { cookie: `${sessions.cookieName}=${exchanged.sessionToken}` },
    },
  };
});

const provide = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | EnvironmentAuth.EnvironmentAuth
    | SecureRandom.SecureRandom
    | SessionStore.SessionStore
    | Scope.Scope
  >,
) =>
  effect.pipe(Effect.scoped, Effect.provide(Layer.merge(layerEnvironmentAuth, NodeCrypto.layer)));

it.live(
  "only the desktop's own session reads or unlocks a stuck tab; paired, Connect, MCP and cookie sessions are refused",
  () =>
    provide(
      Effect.gen(function* () {
        const kit = yield* harness;
        expect(kit.jobs.tabs.locks().map((lock) => lock.tabId)).toEqual([TAB]);
        for (const [name, headers] of Object.entries(kit.others)) {
          for (const [method, path, body] of [
            ["GET", SECRET_JOB_ROUTES.locks, undefined],
            ["GET", `${SECRET_JOB_ROUTES.claim}?wait=0`, undefined],
            ["POST", SECRET_JOB_ROUTES.unlockBegin, { tabId: TAB }],
            ["POST", SECRET_JOB_ROUTES.unlock, { tabId: TAB, gesture: "anything" }],
          ] as const) {
            const refused = yield* kit.call(method, path, headers, body);
            expect({
              name,
              path,
              refused: refused.status === 401 || refused.status === 403,
            }).toEqual({
              name,
              path,
              refused: true,
            });
          }
        }
        expect(kit.jobs.tabs.locks().map((lock) => lock.tabId)).toEqual([TAB]);
        expect((yield* kit.call("GET", SECRET_JOB_ROUTES.locks, kit.desktop)).status).toBe(200);
      }),
    ),
);

it.live("a stuck tab unlocks only with a fresh, single-use gesture token minted for that tab", () =>
  provide(
    Effect.gen(function* () {
      const kit = yield* harness;
      const begin = (tabId: string) =>
        kit.call("POST", SECRET_JOB_ROUTES.unlockBegin, kit.desktop, { tabId });
      const unlock = (tabId: string, gesture: unknown) =>
        kit.call("POST", SECRET_JOB_ROUTES.unlock, kit.desktop, { tabId, gesture });

      expect((yield* unlock(TAB, undefined)).status).toBe(400);
      expect((yield* unlock(TAB, "forged-token")).body).toEqual({ unlocked: false });
      expect(kit.jobs.tabs.isMarked(TAB)).toBe(true);

      expect((yield* begin(OTHER_TAB)).status).toBe(409);
      expect((yield* begin("tab_unknown")).status).toBe(409);

      const first = (yield* begin(TAB)).body as { gesture: string };
      expect(first.gesture.length).toBeGreaterThanOrEqual(32);
      expect((yield* unlock(OTHER_TAB, first.gesture)).body).toEqual({ unlocked: false });
      expect(kit.jobs.tabs.isMarked(OTHER_TAB)).toBe(true);

      kit.clock.now += 60_000;
      expect((yield* unlock(TAB, first.gesture)).body).toEqual({ unlocked: false });
      expect(kit.jobs.tabs.isMarked(TAB)).toBe(true);

      const second = (yield* begin(TAB)).body as { gesture: string };
      expect(second.gesture).not.toBe(first.gesture);
      expect((yield* unlock(TAB, second.gesture)).body).toEqual({ unlocked: true });
      expect(kit.jobs.tabs.isMarked(TAB)).toBe(false);
      expect((yield* unlock(TAB, second.gesture)).body).toEqual({ unlocked: false });
    }),
  ),
);

it.live(
  "a gesture minted for a stuck tab does nothing once the tab is no longer reported stuck",
  () =>
    provide(
      Effect.gen(function* () {
        const kit = yield* harness;
        const minted = (yield* kit.call("POST", SECRET_JOB_ROUTES.unlockBegin, kit.desktop, {
          tabId: TAB,
        })).body as { gesture: string };
        kit.jobs.tabs.clear(TAB);
        kit.jobs.tabs.beginFill(TAB)(true);
        expect(kit.jobs.tabs.locks()).toEqual([]);
        const result = yield* kit.call("POST", SECRET_JOB_ROUTES.unlock, kit.desktop, {
          tabId: TAB,
          gesture: minted.gesture,
        });
        expect(result.body).toEqual({ unlocked: false });
        expect(kit.jobs.tabs.isMarked(TAB)).toBe(true);
      }),
    ),
);
