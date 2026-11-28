/**
 * Tabs across machines: last writer wins per field by hybrid logical
 * clock, tombstones, fractional positions; Lewis is the hub. Never cookies, credentials or history.
 * Sealed sessions sync through Keystone instead: pull vault metadata by cursor, then check out.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { JsonValue, WheelhouseMachine } from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import { BrowserItemId, BrowserUrl } from "./browser.ts";
import { SessionVaultEntry } from "./secrets.ts";

/** `<wall ms, 13 digits>-<counter, 6 digits>-<machine>`; compares as a string. */
export const HybridLogicalClock = Schema.String.check(
  Schema.isPattern(/^\d{13}-\d{6}-(pc|mac|lewis|cloud)$/),
);
export type HybridLogicalClock = typeof HybridLogicalClock.Type;

export function formatHlc(wallMs: number, counter: number, machine: WheelhouseMachine): string {
  return `${String(wallMs).padStart(13, "0")}-${String(counter).padStart(6, "0")}-${machine}`;
}

/** @public */
export const SYNC_RECORD_KINDS = [
  "space",
  "favorite",
  "pinned",
  "folder",
  "today",
  "split",
  "boost",
  "sitePref",
] as const;
export const SyncRecordKind = Schema.Literals(SYNC_RECORD_KINDS);
export type SyncRecordKind = typeof SyncRecordKind.Type;

/** Lexicographic fractional position key (`a0`, `a0V`, ...). */
export const FractionalPosition = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.isPattern(/^[0-9A-Za-z]+$/),
);
export type FractionalPosition = typeof FractionalPosition.Type;

export const SyncOp = Schema.Struct({
  kind: SyncRecordKind,
  recordId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  /** Null with `deleted` true writes a tombstone for the whole record. */
  field: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  value: JsonValue,
  deleted: Schema.Boolean,
  hlc: HybridLogicalClock,
  machine: WheelhouseMachine,
});
export type SyncOp = typeof SyncOp.Type;

/** Last writer wins per field; a tombstone wins over writes older than it. */
export function syncOpWins(incoming: SyncOp, current: SyncOp | undefined): boolean {
  return current === undefined || incoming.hlc > current.hlc;
}

export const SyncCursor = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type SyncCursor = typeof SyncCursor.Type;

export const SyncPullRequest = Schema.Struct({
  since: Schema.NullOr(SyncCursor),
  limit: NonNegativeInt,
});
export type SyncPullRequest = typeof SyncPullRequest.Type;

export const SyncPullResult = Schema.Struct({
  ops: Schema.Array(SyncOp),
  cursor: SyncCursor,
  more: Schema.Boolean,
});
export type SyncPullResult = typeof SyncPullResult.Type;

export const SyncPushRequest = Schema.Struct({ ops: Schema.Array(SyncOp) });
export type SyncPushRequest = typeof SyncPushRequest.Type;

export const SyncPushResult = Schema.Struct({
  accepted: NonNegativeInt,
  superseded: NonNegativeInt,
  cursor: SyncCursor,
});
export type SyncPushResult = typeof SyncPushResult.Type;

/** @public */
export const SYNC_HTTP_ROUTES = {
  pull: "/api/slp-browser/sync/pull",
  push: "/api/slp-browser/sync/push",
} as const;

export const ContinueHereInput = Schema.Struct({
  machine: WheelhouseMachine,
  itemId: BrowserItemId,
  url: BrowserUrl,
  navigationIndex: Schema.NullOr(NonNegativeInt),
});
export type ContinueHereInput = typeof ContinueHereInput.Type;

export const SessionVaultPullRequest = Schema.Struct({ since: Schema.NullOr(SyncCursor) });
export type SessionVaultPullRequest = typeof SessionVaultPullRequest.Type;

export const SessionVaultPullResult = Schema.Struct({
  entries: Schema.Array(SessionVaultEntry),
  cursor: SyncCursor,
  pulledAt: IsoDateTime,
});
export type SessionVaultPullResult = typeof SessionVaultPullResult.Type;

export const SyncStatus = Schema.Struct({
  machine: WheelhouseMachine,
  hubReachable: Schema.Boolean,
  lastPulledAt: Schema.NullOr(IsoDateTime),
  lastPushedAt: Schema.NullOr(IsoDateTime),
  pendingOps: NonNegativeInt,
  vaultLastPulledAt: Schema.NullOr(IsoDateTime),
});
export type SyncStatus = typeof SyncStatus.Type;

/** @public */
export const SYNC_AREA = defineArea({
  area: "sync",
  methods: {
    status: { input: Schema.Void, output: SyncStatus },
    syncNow: { input: Schema.Void, output: SyncStatus },
    continueHere: { input: ContinueHereInput, output: Schema.Void },
  },
  events: {
    statusChanged: SyncStatus,
  },
});
