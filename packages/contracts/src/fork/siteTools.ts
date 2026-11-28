/**
 * Site to API: endpoints inferred from the network tap,
 * called as the app itself from inside a live tab, and site skills published to Keystone. The tap
 * stores header names and where each auth value came from, never header values.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { PreviewTabId } from "../preview.ts";
import { RiskClass } from "./actions.ts";
import {
  ClientSlug,
  JsonSchemaObject,
  JsonValue,
  ReplayScriptId,
  SiteEndpointId,
} from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import { BrowserOrigin } from "./browser.ts";

export const HttpMethod = Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]);
export type HttpMethod = typeof HttpMethod.Type;

export const AuthValueSource = Schema.Literals([
  "cookie",
  "localStorage",
  "sessionStorage",
  "csrfMeta",
  "responseHeader",
  "constant",
  "none",
]);
export type AuthValueSource = typeof AuthValueSource.Type;

export const CapturedHeader = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  source: AuthValueSource,
  /** The cookie name, storage key or meta name the value came from; never the value. */
  sourceKey: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
});
export type CapturedHeader = typeof CapturedHeader.Type;

export const SiteEndpointVerification = Schema.Struct({
  status: Schema.Literals(["unverified", "verified", "expired"]),
  verifiedAt: Schema.NullOr(IsoDateTime),
});
export type SiteEndpointVerification = typeof SiteEndpointVerification.Type;

/** @public */
export const SITE_ENDPOINT_VERIFIED_TTL_MS = 14 * 86_400_000;

export const SiteEndpoint = Schema.Struct({
  id: SiteEndpointId,
  origin: BrowserOrigin,
  /** `ghl.searchContacts` style. */
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  description: Schema.String.check(Schema.isMaxLength(1_024)),
  method: HttpMethod,
  pathTemplate: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
  querySchema: Schema.NullOr(JsonSchemaObject),
  bodySchema: Schema.NullOr(JsonSchemaObject),
  responseSchema: Schema.NullOr(JsonSchemaObject),
  headers: Schema.Array(CapturedHeader),
  risk: RiskClass,
  riskOverriddenByWill: Schema.Boolean,
  verification: SiteEndpointVerification,
  observedCount: NonNegativeInt,
  updatedAt: IsoDateTime,
});
export type SiteEndpoint = typeof SiteEndpoint.Type;

export const SiteToolsInput = Schema.Struct({ origin: BrowserOrigin });
export type SiteToolsInput = typeof SiteToolsInput.Type;

export const SiteCallInput = Schema.Struct({
  tool: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  args: Schema.Record(Schema.String, JsonValue),
});
export type SiteCallInput = typeof SiteCallInput.Type;

/** @public */
export const SITE_CALL_MAX_BODY_CHARS = 200_000;

export const SiteCallResult = Schema.Struct({
  status: Schema.Int,
  body: JsonValue,
  truncated: Schema.Boolean,
  ranInTab: Schema.NullOr(PreviewTabId),
});
export type SiteCallResult = typeof SiteCallResult.Type;

export const SiteTeachInput = Schema.Struct({
  tabId: PreviewTabId,
  enabled: Schema.Boolean,
});
export type SiteTeachInput = typeof SiteTeachInput.Type;

/** Whether an origin's network capture is on, so the chip can show it after a remount. */
export const SiteToolsStatus = Schema.Struct({ taught: Schema.Boolean });
export type SiteToolsStatus = typeof SiteToolsStatus.Type;

/** One response field Will can approve for disclosure. */
export const SiteReviewField = Schema.Struct({
  path: Schema.String.check(Schema.isMaxLength(512)),
  type: Schema.Literals(["string", "number", "integer", "boolean"]),
});
export type SiteReviewField = typeof SiteReviewField.Type;

/** A placeholder the tap could not name, and where it appears. */
export const SiteUnnamedPart = Schema.Struct({
  placeholder: Schema.String.check(Schema.isPattern(/^\{[wk]-[0-9a-f]{8}\}$/)),
  kind: Schema.Literals(["segment", "key"]),
  where: Schema.Array(Schema.Literals(["path", "query", "body", "response"])),
});
export type SiteUnnamedPart = typeof SiteUnnamedPart.Type;

/** One endpoint as Will's review shows it: its unnamed words, read mark and disclosure. */
export const SiteEndpointReview = Schema.Struct({
  endpoint: SiteEndpoint,
  unnamed: Schema.Array(SiteUnnamedPart),
  markedRead: Schema.Boolean,
  fields: Schema.Array(SiteReviewField),
  disclosure: Schema.NullOr(Schema.Array(SiteReviewField)),
});
export type SiteEndpointReview = typeof SiteEndpointReview.Type;

/** What a review action did; `reason` and `fields` say why it refused. */
export const SiteReviewOutcome = Schema.Struct({
  ok: Schema.Boolean,
  reason: Schema.optionalKey(Schema.String),
  renamed: Schema.optionalKey(NonNegativeInt),
  fields: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type SiteReviewOutcome = typeof SiteReviewOutcome.Type;

export const SiteSkillScope = Schema.Union([
  Schema.TaggedStruct("Team", {}),
  Schema.TaggedStruct("Users", {
    users: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(320))).check(
      Schema.isMinLength(1),
    ),
  }),
  Schema.TaggedStruct("Clients", {
    clients: Schema.Array(ClientSlug).check(Schema.isMinLength(1)),
  }),
]);
export type SiteSkillScope = typeof SiteSkillScope.Type;

const PageControlName = TrimmedNonEmptyString.check(Schema.isMaxLength(200));

/**
 * The page controls a site skill names: when it lists money
 * controls, only those ask as money on the site; message controls and send shortcuts always ask.
 */
export const SitePageControls = Schema.Struct({
  moneyControls: Schema.Array(PageControlName),
  messageControls: Schema.Array(PageControlName),
  sendShortcuts: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
});
export type SitePageControls = typeof SitePageControls.Type;

/** What `skill_publish` sends to Keystone: no secrets, cookies or personal preferences. */
export const SiteSkill = Schema.Struct({
  origin: BrowserOrigin,
  version: NonNegativeInt,
  manual: Schema.String.check(Schema.isMaxLength(64_000)),
  endpoints: Schema.Array(SiteEndpoint),
  replayScripts: Schema.Array(ReplayScriptId),
  scope: SiteSkillScope,
  pageControls: Schema.optionalKey(SitePageControls),
});
export type SiteSkill = typeof SiteSkill.Type;

/** @public */
export const SITE_TOOLS_HTTP_PREFIX = "/api/slp-browser/site-tools";

/** @public */
export const SITE_TOOLS_AREA = defineArea({
  area: "siteTools",
  methods: {
    list: { input: SiteToolsInput, output: Schema.Array(SiteEndpoint) },
    status: { input: SiteToolsInput, output: SiteToolsStatus },
    teach: { input: SiteTeachInput, output: Schema.Void },
    overrideRisk: {
      input: Schema.Struct({ endpointId: SiteEndpointId, risk: RiskClass }),
      output: Schema.Void,
    },
    review: { input: SiteToolsInput, output: Schema.Array(SiteEndpointReview) },
    nameWord: {
      input: Schema.Struct({
        origin: BrowserOrigin,
        placeholder: Schema.String.check(Schema.isMaxLength(16)),
        word: Schema.String.check(Schema.isMaxLength(128)),
      }),
      output: SiteReviewOutcome,
    },
    markRead: {
      input: Schema.Struct({ endpointId: SiteEndpointId, marked: Schema.Boolean }),
      output: SiteReviewOutcome,
    },
    setDisclosure: {
      input: Schema.Struct({
        endpointId: SiteEndpointId,
        fields: Schema.NullOr(Schema.Array(SiteReviewField).check(Schema.isMaxLength(256))),
      }),
      output: SiteReviewOutcome,
    },
  },
  events: {
    endpointsChanged: Schema.Struct({ origin: BrowserOrigin }),
  },
});
