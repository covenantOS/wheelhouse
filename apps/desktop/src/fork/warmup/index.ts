// @effect-diagnostics globalTimersInEffect:off - the warm loop is a plain interval that unrefs.

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { WARMUP_AREA } from "@t3tools/contracts";

import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import { SlpBrowserTabs } from "../browser/tabs/TabEngine.ts";
import { WarmupService, WarmupStats } from "./WarmupService.ts";
import { SlpBrowserDatabase } from "../browser/store/BrowserStore.ts";

const areaError = (method: string) => (cause: unknown) =>
  new AreaHandlerError({ area: "warmup", method, message: String(cause) });

/**
 * predictive warmup. The service warms on its own timer
 * and the `warmup` area lets the renderer read the current candidates or warm them now.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const tabs = yield* SlpBrowserTabs;
    const bridge = yield* WheelhouseAreaBridge;

    const db = (yield* SlpBrowserDatabase).connection;

    const service = new WarmupService({ store, tabs, stats: new WarmupStats(db) });
    const context = yield* Effect.context<never>();
    const run = Effect.runPromiseWith(context);

    yield* bridge.register(WARMUP_AREA, {
      candidates: () => service.candidates().pipe(Effect.mapError(areaError("candidates"))),
      warm: () => service.warm().pipe(Effect.mapError(areaError("warm"))),
    });

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const timer = setInterval(() => {
          void run(service.warm().pipe(Effect.ignore)).catch(() => undefined);
        }, 2_000);
        timer.unref?.();
        return timer;
      }),
      (timer) => Effect.sync(() => clearInterval(timer)),
    );
  }),
);
