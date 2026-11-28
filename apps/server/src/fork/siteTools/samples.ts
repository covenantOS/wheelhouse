/**
 * The network-tap's record of one XHR/fetch exchange. Header
 * entries carry names and where their value came from; values never leave the page or this
 * process. Bodies arrive already secret-redacted from `redact.ts`.
 */
import * as Schema from "effect/Schema";

import { JsonValue, NonNegativeInt, TrimmedNonEmptyString } from "@t3tools/contracts";
import { CapturedHeader, HttpMethod } from "@t3tools/contracts";

export const CapturedSample = Schema.Struct({
  method: HttpMethod,
  url: Schema.String.check(Schema.isMaxLength(8_192)),
  /** Header names + resolved sources only. A name with source `none` carries no auth meaning. */
  requestHeaders: Schema.Array(CapturedHeader),
  requestBody: Schema.NullOr(JsonValue),
  responseStatus: Schema.Int,
  responseBody: Schema.NullOr(JsonValue),
  /** Network subscriptions whose `equals` predicate the tap evaluated true next to the values. */
  matched: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(Schema.isMaxLength(64)),
  ),
});
export type CapturedSample = typeof CapturedSample.Type;

export const CapturedBatch = Schema.Struct({
  origin: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  /** The tab the samples came from, so network subscriptions can match on it. */
  tabId: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  samples: Schema.Array(CapturedSample),
  /** Exchanges the tap dropped before they could be sent; consumers surface this as overflow. */
  dropped: Schema.optionalKey(NonNegativeInt),
});
export type CapturedBatch = typeof CapturedBatch.Type;
