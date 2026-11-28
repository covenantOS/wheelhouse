// @effect-diagnostics globalTimers:off processEnvInEffect:off globalFetch:off effectFnOpportunity:off - the transport is a plain fetch with a timeout, configured once at startup.

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  SYNC_AREA,
  SYNC_HTTP_ROUTES,
  SyncPullResult,
  SyncPushResult,
  type ContinueHereInput,
  type SyncPullRequest,
  type SyncPushRequest,
  type SyncStatus,
  type WheelhouseMachine,
} from "@t3tools/contracts";

import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { SyncEngine, SyncTransportError, type SyncTransport } from "./SyncEngine.ts";
import { SyncLog } from "./SyncLog.ts";
import { makeStoreSyncTarget } from "./StoreSyncTarget.ts";
import { SlpBrowserDatabase } from "../browser/store/BrowserStore.ts";

const DEFAULT_HUB_URL = "http://127.0.0.1:3773";
const REQUEST_TIMEOUT_MS = 15_000;

const machineFromEnv = (): WheelhouseMachine => {
  const value = process.env.WHEELHOUSE_MACHINE;
  return value === "pc" || value === "mac" || value === "lewis" || value === "cloud" ? value : "pc";
};

const hubUrl = (): string => process.env.WHEELHOUSE_SYNC_HUB_URL ?? DEFAULT_HUB_URL;

const postJson = async (path: string, body: unknown): Promise<unknown> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${hubUrl()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`hub ${path} returned ${String(response.status)}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};

const transportError = (operation: string) => (cause: unknown) =>
  new SyncTransportError({ operation, message: String(cause) });

/** The peer-link transport: two POSTs. The engine's next sync retries; nothing loops here. */
const makeHttpTransport = (): SyncTransport => ({
  pull: (request: SyncPullRequest) =>
    Effect.tryPromise({
      try: () => postJson(SYNC_HTTP_ROUTES.pull, request),
      catch: transportError("pull"),
    }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(SyncPullResult)), Effect.orDie),
  push: (request: SyncPushRequest) =>
    Effect.tryPromise({
      try: () => postJson(SYNC_HTTP_ROUTES.push, request),
      catch: transportError("push"),
    }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(SyncPushResult)), Effect.orDie),
});

const areaError = (method: string) => (cause: unknown) =>
  new AreaHandlerError({ area: "sync", method, message: String(cause) });

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const bridge = yield* WheelhouseAreaBridge;

    const db = (yield* SlpBrowserDatabase).connection;

    const log = new SyncLog(db);
    const engine = new SyncEngine({
      machine: machineFromEnv(),
      log,
      target: makeStoreSyncTarget(store, log),
      transport: makeHttpTransport(),
    });

    const status = (reachable: boolean): SyncStatus => engine.status(reachable);

    yield* bridge.register(SYNC_AREA, {
      status: () => Effect.succeed(status(true)),
      syncNow: () =>
        engine.syncNow().pipe(
          Effect.map(() => status(true)),
          Effect.catchCause(() => Effect.succeed(status(false))),
        ),
      continueHere: Effect.fn("syncArea.continueHere")(
        function* (input: ContinueHereInput) {
          const item = yield* store.getItem(input.itemId).pipe(Effect.option);
          if (item._tag === "None") {
            return yield* new AreaHandlerError({
              area: "sync",
              method: "continueHere",
              message: "That tab is not on this machine.",
            });
          }
          yield* store.updateItemLive(input.itemId, { url: input.url });
          yield* store.touchItemShown(input.itemId);
        },
        Effect.mapError(areaError("continueHere")),
      ),
    });
  }),
);
