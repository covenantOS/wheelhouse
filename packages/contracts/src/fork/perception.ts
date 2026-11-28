/**
 * Perception: page maps, the workspace view and event
 * subscriptions. A page map is built from the AX tree, DOM and captured endpoints and stays under
 * `PAGE_MAP_MAX_TOKENS`.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { PreviewTabId } from "../preview.ts";
import { RiskClass } from "./actions.ts";
import { AgentKey, EventSubscriptionId, JsonValue, SiteEndpointId, Sha256Hex } from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import { BrowserOrigin, BrowserTitle, BrowserUrl, SpaceId } from "./browser.ts";

/** @public */
export const PAGE_MAP_MAX_TOKENS = 1_500;
/** @public */
export const SPACE_READ_MAX_WOKEN_TABS = 6;

/** @public */
export const PAGE_KINDS = [
  "list",
  "detail",
  "form",
  "search",
  "checkout",
  "login",
  "dashboard",
  "article",
  "app",
  "unknown",
] as const;
export const PageKind = Schema.Literals(PAGE_KINDS);
export type PageKind = typeof PageKind.Type;

const Ref = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
const ShortText = Schema.String.check(Schema.isMaxLength(512));

export const PageEntity = Schema.Struct({
  type: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  name: ShortText,
  source: Schema.Literals(["schema.org", "opengraph", "nap", "dom"]),
  fields: Schema.Record(Schema.String, Schema.String.check(Schema.isMaxLength(1_024))),
});
export type PageEntity = typeof PageEntity.Type;

export const PageTable = Schema.Struct({
  ref: Ref,
  headers: Schema.Array(ShortText),
  rowCount: NonNegativeInt,
});
export type PageTable = typeof PageTable.Type;

export const PageFormField = Schema.Struct({
  ref: Ref,
  label: ShortText,
  type: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  required: Schema.Boolean,
  autocomplete: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  secret: Schema.Boolean,
});
export type PageFormField = typeof PageFormField.Type;

export const PageForm = Schema.Struct({
  ref: Ref,
  name: ShortText,
  fields: Schema.Array(PageFormField),
});
export type PageForm = typeof PageForm.Type;

export const PageAction = Schema.Struct({
  ref: Ref,
  label: ShortText,
  risk: RiskClass,
});
export type PageAction = typeof PageAction.Type;

export const PageMap = Schema.Struct({
  url: BrowserUrl,
  pathTemplate: Schema.String.check(Schema.isMaxLength(2_048)),
  structureHash: Sha256Hex,
  kind: PageKind,
  title: BrowserTitle,
  entities: Schema.Array(PageEntity),
  tables: Schema.Array(PageTable),
  forms: Schema.Array(PageForm),
  actions: Schema.Array(PageAction),
  pagination: Schema.NullOr(
    Schema.Struct({ current: NonNegativeInt, total: Schema.NullOr(NonNegativeInt) }),
  ),
  signedIn: Schema.NullOr(Schema.Boolean),
  siteTools: Schema.Array(SiteEndpointId),
  manualExcerpt: Schema.NullOr(Schema.String.check(Schema.isMaxLength(8_000))),
  tokenEstimate: NonNegativeInt,
  builtAt: IsoDateTime,
});
export type PageMap = typeof PageMap.Type;

export const PageMapInput = Schema.Struct({ tabId: PreviewTabId });
export type PageMapInput = typeof PageMapInput.Type;

export const SpaceReadInput = Schema.Struct({
  space: Schema.NullOr(SpaceId),
  question: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_024))),
  wake: NonNegativeInt.check(Schema.isLessThanOrEqualTo(SPACE_READ_MAX_WOKEN_TABS)),
});
export type SpaceReadInput = typeof SpaceReadInput.Type;

export const SpaceReadResult = Schema.Struct({
  awake: Schema.Array(Schema.Struct({ tabId: PreviewTabId, map: PageMap })),
  sleeping: Schema.Array(
    Schema.Struct({ title: BrowserTitle, origin: Schema.NullOr(BrowserOrigin) }),
  ),
  merged: Schema.Array(
    Schema.Record(Schema.String, Schema.String.check(Schema.isMaxLength(1_024))),
  ),
});
export type SpaceReadResult = typeof SpaceReadResult.Type;

export const EventSource = Schema.Union([
  Schema.TaggedStruct("Dom", {
    tabId: PreviewTabId,
    selector: TrimmedNonEmptyString.check(Schema.isMaxLength(1_024)),
    condition: Schema.Literals(["appears", "disappears", "text-changes"]),
  }),
  Schema.TaggedStruct("Network", {
    tabId: PreviewTabId,
    pathTemplate: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
    field: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
    equals: Schema.NullOr(JsonValue),
  }),
  Schema.TaggedStruct("FormError", { tabId: PreviewTabId }),
  Schema.TaggedStruct("Download", { tabId: Schema.NullOr(PreviewTabId) }),
  Schema.TaggedStruct("Dialog", { tabId: PreviewTabId }),
  Schema.TaggedStruct("Navigation", { tabId: PreviewTabId }),
  Schema.TaggedStruct("AppEvent", {
    appId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
    event: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  }),
  Schema.TaggedStruct("Mail", { query: TrimmedNonEmptyString.check(Schema.isMaxLength(1_024)) }),
]);
export type EventSource = typeof EventSource.Type;

export const EventDelivery = Schema.Literals(["wake", "steer", "botTrigger"]);
export type EventDelivery = typeof EventDelivery.Type;

export const EventSubscription = Schema.Struct({
  id: EventSubscriptionId,
  owner: AgentKey,
  source: EventSource,
  deliver: EventDelivery,
  createdAt: IsoDateTime,
});
export type EventSubscription = typeof EventSubscription.Type;

export const WaitEventInput = Schema.Struct({
  subscriptionId: EventSubscriptionId,
  timeoutMs: NonNegativeInt.check(Schema.isLessThanOrEqualTo(600_000)),
});
export type WaitEventInput = typeof WaitEventInput.Type;

export const WaitEventResult = Schema.Union([
  Schema.TaggedStruct("Fired", { at: IsoDateTime, detail: JsonValue }),
  Schema.TaggedStruct("TimedOut", {}),
  Schema.TaggedStruct("Stopped", {}),
]);
export type WaitEventResult = typeof WaitEventResult.Type;

/** @public */
export const PERCEPTION_HTTP_PREFIX = "/api/slp-browser/perception";

/** @public */
export const PERCEPTION_AREA = defineArea({
  area: "perception",
  methods: {
    pageMap: { input: PageMapInput, output: Schema.NullOr(PageMap) },
  },
  events: {},
});
