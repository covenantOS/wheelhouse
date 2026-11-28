import { SecureRandom } from "effect/crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { BOOSTS_AREA, BoostId, type BrowserOrigin } from "@t3tools/contracts";

import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { registerDesktopCdpTap } from "../cdpTaps.ts";
import { BoostService } from "./BoostService.ts";
import { BoostStore } from "./BoostStore.ts";
import { SlpBrowserDatabase } from "../browser/store/BrowserStore.ts";

const areaError = (method: string) => (cause: unknown) =>
  new AreaHandlerError({ area: "boosts", method, message: String(cause) });

/**
 * agent-written Boosts. The store is the browser store's
 * `boosts` table; the CDP tap registers each origin's scripts on attach and re-applies them on a
 * main-frame navigation, so a boost survives a restart and a reload.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const bridge = yield* WheelhouseAreaBridge;

    const db = (yield* SlpBrowserDatabase).connection;

    const service = new BoostService(new BoostStore(db));
    const context = yield* Effect.context<never>();
    const run = Effect.runPromiseWith(context);

    yield* Effect.acquireRelease(
      Effect.sync(() =>
        registerDesktopCdpTap({
          name: "boosts",
          attached: (webContentsId, send) => {
            void run(service.attach(webContentsId, send)).catch(() => undefined);
          },
          message: (webContentsId, method, params) => {
            if (method !== "Page.frameNavigated") return;
            const frame = params.frame as { url?: unknown; parentId?: unknown } | undefined;
            if (frame === undefined || frame.parentId !== undefined) return;
            if (typeof frame.url !== "string") return;
            void run(service.navigated(webContentsId, frame.url)).catch(() => undefined);
          },
          detached: (webContentsId) => {
            service.detach(webContentsId);
          },
        }),
      ),
      (unregister) => Effect.sync(unregister),
    );

    yield* bridge.register(BOOSTS_AREA, {
      list: (input) => Effect.succeed(service.list(input.origin)),
      write: (input) =>
        service
          .write({
            id: BoostId.make(
              `boost_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 16)}`,
            ),
            origin: input.origin,
            name: input.name,
            css: input.css,
            js: input.js,
            author: "agent",
          })
          .pipe(Effect.mapError(areaError("write"))),
      setEnabled: (input) =>
        service.setEnabled(input.id, input.enabled).pipe(Effect.mapError(areaError("setEnabled"))),
    });
  }),
);

export type { BoostId, BrowserOrigin };
