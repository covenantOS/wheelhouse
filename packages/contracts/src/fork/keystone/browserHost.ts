import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import { TrimmedNonEmptyString } from "../../baseSchemas.ts";
import { BrowserProfileId } from "../../browserProfile.ts";
import { BrowserItemId, BrowserWindowId, SpaceId } from "../browser.ts";
import type { TeachHealEvent, TeachKeystoneStep } from "./teachKeystone.ts";

export const BrowserEngineKind = Schema.Literals(["electron", "chromium"]);
export type BrowserEngineKind = typeof BrowserEngineKind.Type;

export const BrowserHostPartition = Schema.Struct({
  profileId: BrowserProfileId,
  partition: TrimmedNonEmptyString,
  persistent: Schema.Boolean,
});
export type BrowserHostPartition = typeof BrowserHostPartition.Type;

export const BrowserHostSpace = Schema.Struct({
  id: SpaceId,
  name: TrimmedNonEmptyString,
  profileId: BrowserProfileId,
  partition: TrimmedNonEmptyString,
  activeItemId: Schema.NullOr(BrowserItemId),
  color: Schema.NullOr(Schema.String),
});
export type BrowserHostSpace = typeof BrowserHostSpace.Type;

export const BrowserHostTab = Schema.Struct({
  itemId: BrowserItemId,
  tabId: TrimmedNonEmptyString,
  spaceId: Schema.NullOr(SpaceId),
  profileId: BrowserProfileId,
  partition: TrimmedNonEmptyString,
  url: Schema.String,
  title: Schema.String,
  live: Schema.Boolean,
  ghost: Schema.Boolean,
  webContentsId: Schema.NullOr(Schema.Number),
});
export type BrowserHostTab = typeof BrowserHostTab.Type;

export const BrowserHostAriaNode = Schema.Struct({
  ref: TrimmedNonEmptyString,
  role: Schema.String,
  name: Schema.String,
  tag: Schema.String,
  selector: Schema.String,
  value: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  checked: Schema.optional(Schema.Boolean),
});
export type BrowserHostAriaNode = typeof BrowserHostAriaNode.Type;

export const BrowserHostDomSnapshot = Schema.Struct({
  tabId: TrimmedNonEmptyString,
  url: Schema.String,
  title: Schema.String,
  capturedAt: TrimmedNonEmptyString,
  text: Schema.String,
  ariaTree: Schema.String,
  elements: Schema.Array(BrowserHostAriaNode),
});
export type BrowserHostDomSnapshot = typeof BrowserHostDomSnapshot.Type;

export const BrowserHostNetworkEvent = Schema.Struct({
  id: TrimmedNonEmptyString,
  tabId: TrimmedNonEmptyString,
  url: Schema.String,
  method: TrimmedNonEmptyString,
  status: Schema.NullOr(Schema.Number),
  contentType: Schema.NullOr(Schema.String),
  requestHeaders: Schema.Record(Schema.String, Schema.String),
  responseHeaders: Schema.Record(Schema.String, Schema.String),
  bodyKeys: Schema.Array(Schema.String),
  capturedAt: TrimmedNonEmptyString,
});
export type BrowserHostNetworkEvent = typeof BrowserHostNetworkEvent.Type;

export const BrowserHostActionKind = Schema.Literals([
  "click",
  "fill",
  "select",
  "check",
  "press",
  "navigate",
]);
export type BrowserHostActionKind = typeof BrowserHostActionKind.Type;

export const BrowserHostActionEvent = Schema.Struct({
  kind: BrowserHostActionKind,
  url: Schema.String,
  selector: Schema.String,
  altSelectors: Schema.Array(Schema.String),
  label: Schema.String,
  tag: Schema.String,
  role: Schema.String,
  inputType: Schema.String,
  value: Schema.optional(Schema.String),
  secretKind: Schema.optional(Schema.Literals(["", "password", "code", "private"])),
  commitLike: Schema.Boolean,
  searchLike: Schema.Boolean,
  checked: Schema.optional(Schema.Boolean),
  key: Schema.optional(Schema.String),
  capturedAt: TrimmedNonEmptyString,
});
export type BrowserHostActionEvent = typeof BrowserHostActionEvent.Type;

export const BrowserHostGhostOptions = Schema.Struct({
  spaceId: SpaceId,
  profileId: Schema.optional(BrowserProfileId),
  url: TrimmedNonEmptyString,
  title: Schema.optional(Schema.String),
  ephemeral: Schema.Boolean,
});
export type BrowserHostGhostOptions = typeof BrowserHostGhostOptions.Type;

export class BrowserHostError extends Schema.TaggedError<BrowserHostError>()("BrowserHostError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

export interface BrowserHostStepResult {
  readonly ok: boolean;
  readonly extracted?: unknown;
  readonly healed?: Omit<TeachHealEvent, "index">;
  readonly error?: string;
  readonly currentUrl?: string;
}

export interface CaptureNetworkEventsOptions {
  readonly sinceMs?: number | undefined;
  readonly sinceIso?: string | undefined;
}

export interface ObserveActionsOptions {
  readonly shouldObserveNavigation?: (url: string) => Effect.Effect<boolean, never>;
}

export interface ExecuteScriptStepOptions {
  readonly expectedOrigin?: string | undefined;
}

export interface BrowserHostPortService {
  readonly engine: BrowserEngineKind;
  readonly listSpaces: () => Effect.Effect<ReadonlyArray<BrowserHostSpace>, BrowserHostError>;
  readonly listTabs: (
    spaceId?: SpaceId,
  ) => Effect.Effect<ReadonlyArray<BrowserHostTab>, BrowserHostError>;
  readonly getActiveTab: (
    windowId?: BrowserWindowId,
  ) => Effect.Effect<BrowserHostTab | null, BrowserHostError>;
  readonly openTab: (input: {
    readonly spaceId: SpaceId;
    readonly url: string;
    readonly title?: string;
  }) => Effect.Effect<BrowserHostTab, BrowserHostError>;
  readonly openGhostTab: (
    options: BrowserHostGhostOptions,
  ) => Effect.Effect<BrowserHostTab, BrowserHostError>;
  readonly closeTab: (itemId: BrowserItemId) => Effect.Effect<void, BrowserHostError>;
  readonly navigate: (tabId: string, url: string) => Effect.Effect<void, BrowserHostError>;
  readonly resolvePartition: (
    profileId: BrowserProfileId,
    options?: { readonly ephemeral?: boolean; readonly scopeId?: string },
  ) => BrowserHostPartition;
  readonly captureSnapshot: (
    tabId: string,
  ) => Effect.Effect<BrowserHostDomSnapshot, BrowserHostError>;
  readonly captureNetworkEvents: (
    tabId: string,
    options?: CaptureNetworkEventsOptions,
  ) => Effect.Effect<ReadonlyArray<BrowserHostNetworkEvent>, BrowserHostError>;
  readonly observeActions: (
    tabId: string,
    options?: ObserveActionsOptions,
  ) => Stream.Stream<BrowserHostActionEvent, BrowserHostError>;
  readonly executeScriptStep: (
    tabId: string,
    step: TeachKeystoneStep,
    params: Readonly<Record<string, string>>,
    options?: ExecuteScriptStepOptions,
  ) => Effect.Effect<BrowserHostStepResult, BrowserHostError>;
}

/**
 * Engine-agnostic browser host boundary. Desktop wires an Electron adapter today so Stage 2
 * can swap Electron for BSD-3 Chromium without changing policy, Teach Keystone, or UI callers.
 */
export class BrowserHostPort extends Context.Service<BrowserHostPort, BrowserHostPortService>()(
  "@t3tools/contracts/fork/keystone/browserHost/BrowserHostPort",
) {}
