import * as Layer from "effect/Layer";

import { layerAgentLink } from "./browser/agents/AgentLeaseRegistry.ts";
import { layer as areaBridgeLayer } from "./areas/AreaBridge.ts";
import * as GhostLane from "./ghost/index.ts";
import * as RecorderLane from "./recorder/index.ts";
import * as DurableTabsLane from "./durableTabs/index.ts";
import * as NetTapLane from "./netTap/index.ts";
import * as PerceptionLane from "./perception/index.ts";
import * as NativeLane from "./native/index.ts";
import * as SecretsLane from "./secrets/index.ts";
import * as FilesLane from "./files/index.ts";
import * as WarmupLane from "./warmup/index.ts";
import * as HistoryLane from "./history/index.ts";
import * as TidyLane from "./tidy/index.ts";
import * as BoostsLane from "./boosts/index.ts";
import * as SyncLane from "./sync/index.ts";
import * as ApprovalsLane from "./approvals/index.ts";
import * as MissionLane from "./mission/index.ts";
import * as KeystoneLane from "./keystone/index.ts";

/**
 * Wheelhouse desktop lanes, including Keystone Cloud (`BrowserHostPort`, Policy Firewall,
 * single-SQLite Action Receipts, and Teach Keystone).
 */
const lanes = Layer.mergeAll(
  GhostLane.layer,
  RecorderLane.layer,
  DurableTabsLane.layer,
  NetTapLane.layer,
  PerceptionLane.layer,
  NativeLane.layer.pipe(Layer.provide(layerAgentLink)),
  SecretsLane.layer.pipe(Layer.provide(layerAgentLink)),
  FilesLane.layer.pipe(Layer.provide(layerAgentLink)),
  WarmupLane.layer,
  HistoryLane.layer,
  TidyLane.layer,
  BoostsLane.layer,
  SyncLane.layer,
  ApprovalsLane.layer,
  MissionLane.layer,
  KeystoneLane.layer.pipe(Layer.provide(layerAgentLink)),
);

/** The area bridge is provided to every lane and stays in the output for the IPC channel. */
export const layer = lanes.pipe(Layer.provideMerge(areaBridgeLayer));
