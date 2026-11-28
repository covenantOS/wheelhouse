/**
 * Arc, smarter: semantic history, smart tidy, predictive
 * warmup and agent-written Boosts. History text and vectors never leave the machine.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { BoostId } from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import {
  BrowserItemId,
  BrowserItemKind,
  BrowserOrigin,
  BrowserTitle,
  BrowserUrl,
  SpaceId,
} from "./browser.ts";

/** @public */
export const HISTORY_EMBEDDING_MODEL = "bge-small-en-v1.5-int8";
/** @public */
export const HISTORY_TEXT_MAX_CHARS = 1_500;

export const SemanticHistoryQuery = Schema.Struct({
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  limit: NonNegativeInt.check(Schema.isLessThanOrEqualTo(100)),
});
export type SemanticHistoryQuery = typeof SemanticHistoryQuery.Type;

export const SemanticHistoryMatch = Schema.Struct({
  url: BrowserUrl,
  title: BrowserTitle,
  visitedAt: IsoDateTime,
  score: Schema.Finite,
  via: Schema.Literals(["text", "vector", "both"]),
});
export type SemanticHistoryMatch = typeof SemanticHistoryMatch.Type;

export const TidyChange = Schema.Union([
  Schema.TaggedStruct("Rename", { itemId: BrowserItemId, title: BrowserTitle }),
  Schema.TaggedStruct("Group", {
    folderTitle: BrowserTitle,
    itemIds: Schema.Array(BrowserItemId).check(Schema.isMinLength(2)),
  }),
  Schema.TaggedStruct("Archive", {
    itemIds: Schema.Array(BrowserItemId).check(Schema.isMinLength(1)),
  }),
]);
export type TidyChange = typeof TidyChange.Type;

export const TidyProposal = Schema.Struct({
  changes: Schema.Array(TidyChange),
  proposedAt: IsoDateTime,
});
export type TidyProposal = typeof TidyProposal.Type;

/** What one item looked like before a tidy batch, so the whole batch reverses in one step. */
export const TidyUndoEntry = Schema.Struct({
  itemId: BrowserItemId,
  customTitle: Schema.NullOr(BrowserTitle),
  parentId: Schema.NullOr(BrowserItemId),
  kind: BrowserItemKind,
  spaceId: Schema.NullOr(SpaceId),
  archived: Schema.Boolean,
  createdFolderId: Schema.NullOr(BrowserItemId),
});
export type TidyUndoEntry = typeof TidyUndoEntry.Type;

/** How many changes a tidy batch made, and the entries that reverse it. */
export const TidyApplyResult = Schema.Struct({
  applied: NonNegativeInt,
  undo: Schema.Array(TidyUndoEntry),
});
export type TidyApplyResult = typeof TidyApplyResult.Type;

export const WarmupCandidate = Schema.Struct({
  itemId: BrowserItemId,
  score: Schema.Finite,
  reason: Schema.Literals(["recency", "time-of-day", "hover", "command-bar", "switch-history"]),
});
export type WarmupCandidate = typeof WarmupCandidate.Type;

/** @public */
export const WARMUP_MAX_CANDIDATES = 3;

export const Boost = Schema.Struct({
  id: BoostId,
  origin: BrowserOrigin,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  css: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200_000))),
  js: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200_000))),
  enabled: Schema.Boolean,
  author: Schema.Literals(["will", "agent"]),
  updatedAt: IsoDateTime,
});
export type Boost = typeof Boost.Type;

/** What an agent writes: the id, author and timestamp are the store's. */
export const BoostWriteInput = Schema.Struct({
  origin: BrowserOrigin,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  css: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200_000))),
  js: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200_000))),
});
export type BoostWriteInput = typeof BoostWriteInput.Type;

/** @public */
export const HISTORY_AREA = defineArea({
  area: "history",
  methods: {
    search: { input: SemanticHistoryQuery, output: Schema.Array(SemanticHistoryMatch) },
  },
  events: {},
});

/** @public */
export const TIDY_AREA = defineArea({
  area: "tidy",
  methods: {
    propose: { input: Schema.Void, output: TidyProposal },
    apply: { input: TidyProposal, output: TidyApplyResult },
    undo: { input: Schema.Array(TidyUndoEntry), output: Schema.Void },
  },
  events: {},
});

/** @public */
export const WARMUP_AREA = defineArea({
  area: "warmup",
  methods: {
    candidates: { input: Schema.Void, output: Schema.Array(WarmupCandidate) },
    warm: { input: Schema.Void, output: Schema.Array(BrowserItemId) },
  },
  events: {},
});

/** @public */
export const BOOSTS_AREA = defineArea({
  area: "boosts",
  methods: {
    list: { input: Schema.Struct({ origin: BrowserOrigin }), output: Schema.Array(Boost) },
    write: { input: BoostWriteInput, output: Boost },
    setEnabled: {
      input: Schema.Struct({ id: BoostId, enabled: Schema.Boolean }),
      output: Schema.Void,
    },
  },
  events: {},
});
