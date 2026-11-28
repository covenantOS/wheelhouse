import * as Layer from "effect/Layer";

import { layer as browserStoreLayer } from "./browser/store/BrowserStore.ts";
import { SlpBrowserTabsLive, SlpBrowserTabBackendLive } from "./browser/tabs/TabEngine.ts";
import {
  SlpBrowserAdblockLive,
  SlpBrowserAdblockEngineLive,
} from "./browser/adblock/SpaceAdBlocker.ts";
import * as AgentLeaseRegistry from "./browser/agents/AgentLeaseRegistry.ts";
import type * as AgentRegistryLayers from "./browser/agents/index.ts";
import { SlpBrowserArcImportLive } from "./browser/import/arcImportService.ts";
import { SlpBrowserLaunchLive, SlpBrowserWindowsLive } from "./windows/BrowserWindows.ts";
import { SlpBrowserBridgeLive } from "./bridge/SlpBrowserIpc.ts";
import { leaseCheckLayer } from "./bridge/AgentHooks.ts";
import { SlpBrowserAgentContextLive } from "./context/agentContextService.ts";
import { layer as browserTrayLayer } from "./windows/BrowserTray.ts";
import * as Wave2 from "./wave2.ts";

const base = Layer.mergeAll(
  browserStoreLayer,
  SlpBrowserTabBackendLive,
  SlpBrowserAdblockEngineLive,
  leaseCheckLayer,
);

const derived = Layer.mergeAll(SlpBrowserTabsLive, SlpBrowserAdblockLive).pipe(
  Layer.provideMerge(base),
);
const windowLayer = SlpBrowserWindowsLive.pipe(Layer.provideMerge(derived));

const engine = Layer.mergeAll(base, derived, windowLayer);

/**
 * Agent control (leases, grants, Stop), the Browser project bootstrap and the Arc import, each
 * built on the store, tab engine and windows above. Wave 2 lanes get the same AgentLink as agent
 * control. Layers are memoized, so nothing is built twice.
 */
const agentControl: typeof AgentRegistryLayers.layer = AgentLeaseRegistry.layerHooks.pipe(
  Layer.provide(Layer.merge(AgentLeaseRegistry.layerAgentLink, browserTrayLayer)),
);

const services = Layer.mergeAll(
  agentControl,
  SlpBrowserAgentContextLive,
  SlpBrowserArcImportLive,
  Wave2.layer.pipe(Layer.provide(AgentLeaseRegistry.layerAgentLink)),
).pipe(Layer.provideMerge(engine));

/**
 * Wheelhouse's desktop services: the browser store, tab engine, ad blocking, browser and
 * Little windows, agent control, the Arc import and the bridge's main-side handlers. Merged into
 * the application layer in main.ts, where the preview manager and window services are available.
 *
 * Bridge registration is scoped (handlers unregister when the app layer closes).
 */
const launch = SlpBrowserLaunchLive.pipe(Layer.provide(services));

export const layer = Layer.mergeAll(
  launch,
  services,
  SlpBrowserBridgeLive.pipe(Layer.provideMerge(services)),
);
