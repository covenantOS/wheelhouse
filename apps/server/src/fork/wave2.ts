import * as Layer from "effect/Layer";

import type { ForkToolkitRegistrars } from "./toolkitRegistrars.ts";
import * as MissionLane from "./mission/index.ts";
import * as ActionsLane from "./actions/index.ts";
import * as SyncLane from "./sync/index.ts";
import * as HumanLane from "./human/index.ts";
import * as RunsLane from "./runs/index.ts";
import * as SecretsLane from "./secrets/index.ts";
import * as FilesLane from "./files/index.ts";
import * as FormsLane from "./forms/index.ts";
import * as PrefsLane from "./prefs/index.ts";
import * as SiteToolsLane from "./siteTools/index.ts";
import * as PerceptionLane from "./perception/index.ts";
import * as NativeLane from "./native/index.ts";
import * as VisionLane from "./vision/index.ts";
import * as BenchLane from "./bench/index.ts";
import * as FabricLane from "./fabric/index.ts";
import * as AdoptLane from "./adopt/index.ts";
import * as KeystoneLane from "./keystone/index.ts";

/**
 * Wheelhouse server lanes in dependency tiers. Keystone Policy Firewall rules and immutable
 * Action Receipts share one consolidated SQLite database with all Wave 2 areas (`areaDatabase.ts`).
 */
const layerFoundation = Layer.mergeAll(
  ActionsLane.layer,
  KeystoneLane.layer,
  MissionLane.layer,
  SyncLane.layer,
  HumanLane.layer,
  SecretsLane.layer,
  FilesLane.layer,
  FormsLane.layer,
  PrefsLane.layer,
  BenchLane.layer,
  FabricLane.layer,
  AdoptLane.layer,
);

/** Vision sits on the one NativeHost the native lane builds; both need ActionPipeline. */
const layerNative = VisionLane.layer.pipe(Layer.provideMerge(NativeLane.layer));

const layerOnPipeline = Layer.mergeAll(SiteToolsLane.layer, layerNative).pipe(
  Layer.provideMerge(layerFoundation),
);

export const layerServices = Layer.mergeAll(
  RunsLane.layer,
  PerceptionLane.layer,
  NativeLane.layerPlanPorts,
).pipe(Layer.provideMerge(layerOnPipeline));

export const layerRoutes = Layer.mergeAll(
  MissionLane.layerRoutes,
  ActionsLane.layerRoutes,
  SyncLane.layerRoutes,
  HumanLane.layerRoutes,
  RunsLane.layerRoutes,
  SecretsLane.layerRoutes,
  FilesLane.layerRoutes,
  FormsLane.layerRoutes,
  PrefsLane.layerRoutes,
  SiteToolsLane.layerRoutes,
  PerceptionLane.layerRoutes,
  NativeLane.layerRoutes,
  VisionLane.layerRoutes,
  BenchLane.layerRoutes,
  FabricLane.layerRoutes,
  AdoptLane.layerRoutes,
  KeystoneLane.layerRoutes,
);

export const layerTools = (registrars: ForkToolkitRegistrars) =>
  Layer.mergeAll(
    MissionLane.layerTools(registrars),
    ActionsLane.layerTools(registrars),
    KeystoneLane.layerTools(registrars),
    SyncLane.layerTools(registrars),
    HumanLane.layerTools(registrars),
    RunsLane.layerTools(registrars),
    SecretsLane.layerTools(registrars),
    FilesLane.layerTools(registrars),
    FormsLane.layerTools(registrars),
    PrefsLane.layerTools(registrars),
    SiteToolsLane.layerTools(registrars),
    PerceptionLane.layerTools(registrars),
    NativeLane.layerTools(registrars),
    VisionLane.layerTools(registrars),
    BenchLane.layerTools(registrars),
    FabricLane.layerTools(registrars),
  );
