import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as McpHttpServer from "../../../mcp/McpHttpServer.ts";
import * as ServerBrowser from "../../../preview/ServerBrowser.ts";
import { AgentControl } from "../agents/AgentControl.ts";
import { serverBrowserHumanControl } from "../agents/ports.ts";
import * as Handlers from "./handlers.ts";
import { registerBrowserSnapshot } from "./snapshot.ts";
import { BrowserToolkitTools } from "./tools.ts";

/**
 * The `browser_*` tools.
 * @public
 */
export const BrowserToolkit = BrowserToolkitTools;

/** McpHttpServer's registration helpers, passed in so this module never imports it at runtime. */
export interface BrowserToolkitRegistrars {
  readonly toolkit: typeof McpHttpServer.toolkitRegistration;
  readonly image: typeof McpHttpServer.imageToolRegistration;
}

const layerHumanControl = Layer.effectDiscard(
  Effect.gen(function* () {
    const browser = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);
    if (browser._tag === "None") return;
    const control = yield* AgentControl;
    yield* control.setHumanControl(serverBrowserHumanControl(browser.value));
  }),
);

export const layer = (registrars: BrowserToolkitRegistrars) =>
  Layer.mergeAll(
    registrars.toolkit(BrowserToolkitTools, Handlers.layerTools),
    registrars.image(registerBrowserSnapshot(), Handlers.layerSnapshot),
    layerHumanControl,
  );
