import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";

import { KEYSTONE_HTTP_PREFIX, type AgentControlEvent } from "@t3tools/contracts";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { openAreaSql } from "../areaDatabase.ts";
import { AgentControl } from "../browser/agents/AgentControl.ts";
import {
  connectFakeDesktop,
  connectFakeHost,
  ENVIRONMENT_ID,
  layerHarness,
  makeRecorder,
} from "../browser/agents/testkit.ts";
import * as KeystoneRoutes from "./routes.ts";
import { KEYSTONE_STORE_MIGRATIONS, KeystoneStore, makeKeystoneStore } from "./store.ts";

const DESKTOP_SEED = "desktop-bootstrap-seed-token-that-is-long-enough";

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
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-keystone-routes-" })));

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerEnvironment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(ENVIRONMENT_ID),
  getDescriptor: Effect.die("unused descriptor"),
});

const layerKeystoneStore = Layer.effect(
  KeystoneStore,
  Effect.gen(function* () {
    const sql = yield* openAreaSql(":memory:", KEYSTONE_STORE_MIGRATIONS, "keystone");
    return makeKeystoneStore(sql);
  }),
);

it.live(
  "POST /kill-switch and /kill-switch/reset broadcast KeystoneKillSwitch over AgentControl.desktopEvents",
  () => {
    const recorder = makeRecorder();
    return Effect.gen(function* () {
      yield* connectFakeHost(recorder);
      yield* connectFakeDesktop(recorder);
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const control = yield* AgentControl;
      const store = yield* KeystoneStore;
      const desktop = yield* auth.exchangeBootstrapCredentialForAccessToken(
        DESKTOP_SEED,
        undefined,
        { deviceType: "desktop" },
      );

      const secondDesktopKillEvents: Extract<AgentControlEvent, { _tag: "KeystoneKillSwitch" }>[] =
        [];
      const subscribed = Deferred.makeUnsafe<void>();
      const gotTriggered = Deferred.makeUnsafe<void>();
      const gotReset = Deferred.makeUnsafe<void>();

      const subscriberFiber = yield* control.desktopEvents.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event._tag === "Activity") {
              Deferred.doneUnsafe(subscribed, Effect.void);
              return;
            }
            if (event._tag !== "KeystoneKillSwitch") return;
            secondDesktopKillEvents.push(event);
            if (event.state.globalRevoked) {
              Deferred.doneUnsafe(gotTriggered, Effect.void);
            } else {
              Deferred.doneUnsafe(gotReset, Effect.void);
            }
          }),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);

      const context = yield* Effect.context<
        AgentControl | KeystoneStore | EnvironmentAuth.EnvironmentAuth
      >();
      const random = yield* SecureRandom.SecureRandom;
      const routes = KeystoneRoutes.layer.pipe(
        Layer.provide(Layer.succeedContext(context)),
        Layer.provide(layerEnvironment),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
      const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
        Context.add(EnvironmentAuth.EnvironmentAuth, auth),
        Context.add(KeystoneStore, store),
        Context.add(AgentControl, control),
      );

      const post = (path: string, body: unknown) =>
        Effect.promise(async () => {
          const response = await handler(
            new Request(`http://127.0.0.1${path}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${desktop.access_token}`,
              },
              body: JSON.stringify(body),
            }),
            requestContext,
          );
          return { status: response.status, body: await response.json().catch(() => null) };
        });

      const triggerRes = yield* post(`${KEYSTONE_HTTP_PREFIX}/kill-switch`, {
        reason: "Remote emergency stop",
      });
      expect(triggerRes.status).toBe(200);
      yield* Deferred.await(gotTriggered);
      expect(secondDesktopKillEvents[0]?.state).toMatchObject({
        globalRevoked: true,
        reason: "Remote emergency stop",
      });

      const resetRes = yield* post(`${KEYSTONE_HTTP_PREFIX}/kill-switch/reset`, {});
      expect(resetRes.status).toBe(200);
      yield* Deferred.await(gotReset);
      expect(secondDesktopKillEvents[1]?.state.globalRevoked).toBe(false);

      // Explicitly blank operationHash at HTTP enqueue must reject with 400.
      const blankHashRes = yield* post(`${KEYSTONE_HTTP_PREFIX}/approvals/enqueue`, {
        agentId: "agent-1",
        origin: "https://portal.example.com",
        action: "submit",
        summary: "Blank hash test",
        target: "#save",
        operationHash: "   ",
      });
      expect(blankHashRes.status).toBe(400);

      // Legacy desktop cutover import that merges revocation state MUST broadcast KeystoneKillSwitch live.
      const gotLegacyImportKill = Deferred.makeUnsafe<void>();
      const importSubscriber = yield* control.desktopEvents.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (
              event._tag === "KeystoneKillSwitch" &&
              event.state.revokedSessions.includes("sess-legacy-cutover")
            ) {
              Deferred.doneUnsafe(gotLegacyImportKill, Effect.void);
            }
          }),
        ),
        Effect.forkScoped,
      );
      const importRes = yield* post(`${KEYSTONE_HTTP_PREFIX}/migrate-legacy-desktop`, {
        sourceId: "desktop-legacy-ks-1",
        rules: [],
        killSwitch: {
          globalRevoked: false,
          revokedSessions: ["sess-legacy-cutover"],
          reason: "Legacy desktop revocation",
          updatedAt: "2026-11-27T18:00:00.000Z",
        },
      });
      expect(importRes.status).toBe(200);
      yield* Deferred.await(gotLegacyImportKill);

      yield* Fiber.interrupt(importSubscriber);
      yield* Fiber.interrupt(subscriberFiber);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          layerHarness(recorder),
          layerEnvironmentAuth,
          layerKeystoneStore.pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    );
  },
);

it.live(
  "seeds AgentControl reconnect kill-switch state from durable Keystone SQLite across server restarts",
  () =>
    Effect.gen(function* () {
      const sql = yield* openAreaSql(":memory:", KEYSTONE_STORE_MIGRATIONS, "keystone");
      const durableStore = makeKeystoneStore(sql);
      // Persist an active global revocation BEFORE AgentControl starts (simulating server restart).
      yield* durableStore.triggerKillSwitch({
        reason: "Persisted before server restart",
      });

      const recorder = makeRecorder();
      const restartedLayer = layerHarness(recorder).pipe(
        Layer.provideMerge(Layer.succeed(KeystoneStore, durableStore)),
      );

      yield* Effect.gen(function* () {
        const control = yield* AgentControl;
        const replayedKill =
          Deferred.makeUnsafe<Extract<AgentControlEvent, { _tag: "KeystoneKillSwitch" }>>();
        const fiber = yield* control.desktopEvents.pipe(
          Stream.runForEach((event) =>
            event._tag === "KeystoneKillSwitch"
              ? Effect.sync(() => {
                  Deferred.doneUnsafe(replayedKill, Effect.succeed(event));
                })
              : Effect.void,
          ),
          Effect.forkScoped,
        );
        const event = yield* Deferred.await(replayedKill);
        expect(event.state.globalRevoked).toBe(true);
        expect(event.state.reason).toBe("Persisted before server restart");
        yield* Fiber.interrupt(fiber);
      }).pipe(Effect.provide(restartedLayer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
