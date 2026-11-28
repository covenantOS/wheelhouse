import { MISSION_AREA } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AreaHandlerError, WheelhouseAreaBridge } from "../areas/areaRegistry.ts";
import { SlpBrowserWindows } from "../windows/BrowserWindows.ts";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const bridge = yield* WheelhouseAreaBridge;
    const windows = yield* SlpBrowserWindows;
    yield* bridge.register(MISSION_AREA, {
      open: (input) =>
        windows.openMissionWindow(input).pipe(
          Effect.mapError(
            (cause) =>
              new AreaHandlerError({
                area: "mission",
                method: "open",
                message: String(cause),
              }),
          ),
        ),
    });
  }),
);
