import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  BrowserTitle as BrowserTitleSchema,
  type BrowserItemId,
  type BrowserItemKind,
  type BrowserUrl,
  type SpaceId,
  type SplitId,
  type SplitLayout,
  type SyncRecordKind,
} from "@t3tools/contracts";

import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";

type BrowserTitle = typeof BrowserTitleSchema.Type;

export class SyncTargetError extends Schema.TaggedError<SyncTargetError>()("SyncTargetError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

/** The winning field set for one record, as the sync log knows it. */
export interface SyncRecord {
  readonly kind: SyncRecordKind;
  readonly recordId: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly deleted: boolean;
}

/**
 * Where a converged record lands. The engine never writes the store directly: it hands the target
 * the winning field set for one record, and the target maps it onto the store's own API so change
 * events, the sidebar and the tab engine all see a normal edit.
 */
export interface SyncTarget {
  readonly applyRecord: (record: SyncRecord) => Effect.Effect<void, SyncTargetError>;
}

/** Remote record id to the local id the store minted for it. */
export interface SyncIdMap {
  readonly localId: (kind: SyncRecordKind, remoteId: string) => string | null;
  readonly mapId: (kind: SyncRecordKind, remoteId: string, localId: string) => void;
}

const fail = (operation: string) => (cause: unknown) =>
  new SyncTargetError({ operation, message: String(cause) });

/** The store throws its not-found errors as defects, so a missing row is caught by cause. */
const orNull = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A | null, never, R> =>
  Effect.catchCause(effect, () => Effect.succeed(null));

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" ? value : null);

const ITEM_KINDS: ReadonlyArray<BrowserItemKind> = ["favorite", "pinned", "folder", "today"];

const itemKind = (value: unknown): BrowserItemKind | null =>
  ITEM_KINDS.find((kind) => kind === value) ?? null;

/** Fractional positions order siblings; the store takes an index, so count the ones before it. */
const indexForPosition = (
  siblings: ReadonlyArray<{ readonly position: number }>,
  position: number | null,
): number => {
  if (position === null) return siblings.length;
  return siblings.filter((sibling) => sibling.position < position).length;
};

export const makeStoreSyncTarget = (
  store: SlpBrowserStore["Service"],
  idMap?: SyncIdMap,
): SyncTarget => {
  const resolve = (kind: SyncRecordKind, recordId: string): string =>
    idMap?.localId(kind, recordId) ?? recordId;
  const remember = (kind: SyncRecordKind, remoteId: string, localId: string): void => {
    if (localId !== remoteId) idMap?.mapId(kind, remoteId, localId);
  };

  const applySpace = Effect.fn("SyncTarget.applySpace")(function* (record: SyncRecord) {
    const spaceId = resolve("space", record.recordId) as SpaceId;
    if (record.deleted) {
      yield* store.deleteSpace({ spaceId }).pipe(Effect.ignore);
      return;
    }
    const existing = yield* orNull(store.getSpace(spaceId));
    if (existing === null) {
      const snapshot = yield* store.snapshot();
      const created = yield* store.createSpace({
        name: (str(record.fields.name) ?? "Space") as never,
        ...(str(record.fields.icon) === null ? {} : { icon: str(record.fields.icon) as never }),
        ...(str(record.fields.color) === null ? {} : { color: str(record.fields.color) as never }),
        ...(str(record.fields.profileId) === null
          ? {}
          : { profileId: str(record.fields.profileId) as never }),
        ...(num(record.fields.archiveAfterMs) === null
          ? {}
          : { archiveAfterMs: num(record.fields.archiveAfterMs) as never }),
        ...(str(record.fields.searchEngine) === null
          ? {}
          : { searchEngine: str(record.fields.searchEngine) as never }),
        index: indexForPosition(snapshot.spaces, num(record.fields.position)),
      });
      remember("space", record.recordId, created.id);
      return;
    }
    const patch: Record<string, unknown> = { spaceId };
    for (const key of ["name", "icon", "color", "profileId", "archiveAfterMs", "searchEngine"]) {
      if (key in record.fields) patch[key] = record.fields[key];
    }
    if (Object.keys(patch).length > 1) {
      yield* store.updateSpace(patch as never);
    }
    const position = num(record.fields.position);
    if (position !== null) {
      const snapshot = yield* store.snapshot();
      yield* store.moveSpace({
        spaceId,
        index: indexForPosition(snapshot.spaces, position),
      });
    }
  });

  const applyItem = Effect.fn("SyncTarget.applyItem")(function* (record: SyncRecord) {
    const itemId = resolve(record.kind, record.recordId) as BrowserItemId;
    if (record.deleted) {
      yield* store.deleteItems([itemId]).pipe(Effect.ignore);
      return;
    }
    const snapshot = yield* store.snapshot();
    const existing = snapshot.items.find((item) => item.id === itemId);
    const kind = itemKind(record.fields.kind) ?? existing?.kind ?? "today";
    const remoteSpaceId = str(record.fields.spaceId);
    const remoteParentId = str(record.fields.parentId);
    const spaceId = (
      remoteSpaceId === null ? (existing?.spaceId ?? null) : resolve("space", remoteSpaceId)
    ) as SpaceId | null;
    const parentId = (
      remoteParentId === null ? (existing?.parentId ?? null) : resolve(record.kind, remoteParentId)
    ) as BrowserItemId | null;
    const position = num(record.fields.position) ?? existing?.position ?? null;
    const siblings = snapshot.items.filter(
      (item) =>
        item.id !== itemId &&
        item.kind === kind &&
        item.spaceId === spaceId &&
        item.parentId === parentId,
    );
    const index = indexForPosition(siblings, position);

    if (existing === undefined) {
      const created = yield* store.createItem({
        kind,
        ...(spaceId === null ? {} : { spaceId }),
        ...(parentId === null ? {} : { parentId }),
        ...(str(record.fields.url) === null ? {} : { url: str(record.fields.url) as BrowserUrl }),
        ...(str(record.fields.title) === null
          ? {}
          : { title: str(record.fields.title) as BrowserTitle }),
        ...(str(record.fields.customTitle) === null
          ? {}
          : { customTitle: str(record.fields.customTitle) as BrowserTitle }),
        index,
      });
      remember(record.kind, record.recordId, created.id);
    } else {
      const live: Record<string, unknown> = {};
      for (const key of ["url", "title", "faviconUrl"]) {
        if (key in record.fields) live[key] = record.fields[key];
      }
      if (Object.keys(live).length > 0) {
        yield* store.updateItemLive(itemId, live as never);
      }
      const patch: Record<string, unknown> = { itemId };
      for (const key of ["customTitle", "pinnedUrl", "keepAwake", "collapsed"]) {
        if (key in record.fields) patch[key] = record.fields[key];
      }
      if (Object.keys(patch).length > 1) {
        yield* store.updateItem(patch as never);
      }
      const moved =
        kind !== existing.kind ||
        spaceId !== existing.spaceId ||
        parentId !== existing.parentId ||
        (position !== null && position !== existing.position);
      if (moved) {
        yield* store.moveItem({
          itemId,
          kind,
          ...(spaceId === null ? {} : { spaceId }),
          parentId,
          index,
        });
      }
    }

    const archivedAt = str(record.fields.archivedAt);
    if (archivedAt !== null) {
      yield* store.archiveItems([itemId]).pipe(Effect.ignore);
    } else if ("archivedAt" in record.fields) {
      yield* store.restoreItem(itemId).pipe(Effect.ignore);
    }
  });

  const applySplit = Effect.fn("SyncTarget.applySplit")(function* (record: SyncRecord) {
    const splitId = resolve("split", record.recordId) as SplitId;
    if (record.deleted) {
      yield* store.dissolveSplit(splitId).pipe(Effect.ignore);
      return;
    }
    const existing = yield* orNull(store.getSplit(splitId));
    const paneItemIds = Array.isArray(record.fields.paneItemIds)
      ? (record.fields.paneItemIds as ReadonlyArray<BrowserItemId>)
      : null;
    if (existing === null) {
      const remoteSpaceId = str(record.fields.spaceId);
      const spaceId = (
        remoteSpaceId === null ? null : resolve("space", remoteSpaceId)
      ) as SpaceId | null;
      if (spaceId === null || paneItemIds === null || paneItemIds.length < 2) return;
      const created = yield* store.createSplit({
        spaceId,
        paneItemIds,
        ...(str(record.fields.layout) === null
          ? {}
          : { layout: str(record.fields.layout) as SplitLayout }),
      });
      remember("split", record.recordId, created.id);
      return;
    }
    const patch: Record<string, unknown> = { splitId };
    if (str(record.fields.layout) !== null) patch.layout = record.fields.layout;
    if (paneItemIds !== null) patch.paneItemIds = paneItemIds;
    if (Array.isArray(record.fields.ratios)) patch.ratios = record.fields.ratios;
    if (Object.keys(patch).length > 1) yield* store.updateSplit(patch as never);
  });

  return {
    applyRecord: Effect.fn("SyncTarget.applyRecord")(
      function* (record: SyncRecord) {
        switch (record.kind) {
          case "space":
            return yield* applySpace(record);
          case "favorite":
          case "pinned":
          case "folder":
          case "today":
            return yield* applyItem(record);
          case "split":
            return yield* applySplit(record);
          case "boost":
          case "sitePref":
            return;
        }
      },
      (effect, record) => effect.pipe(Effect.mapError(fail(`apply.${record.kind}`))),
    ),
  };
};
