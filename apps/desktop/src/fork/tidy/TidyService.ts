// @effect-diagnostics globalDate:off globalDateInEffect:off - tidy stamps wall-clock time.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  type BrowserItem,
  type BrowserItemId,
  type TidyApplyResult,
  type TidyProposal,
  type TidyUndoEntry,
} from "@t3tools/contracts";
import { SlpBrowserStore } from "../browser/store/BrowserStore.ts";
import {
  candidateOf,
  heuristicProposal,
  type TidyCandidate,
  type TidyProposer,
} from "./TidyProposer.ts";

export class TidyApplyError extends Schema.TaggedError<TidyApplyError>()("TidyApplyError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

const fail = (operation: string) => (cause: unknown) =>
  new TidyApplyError({ operation, message: String(cause) });

/**
 * Smart tidy. A proposal is one batch the user accepts or edits; applying
 * it is one undo step, because the service records what every touched item looked like first.
 */
export class TidyService {
  private readonly store: SlpBrowserStore["Service"];
  private readonly proposer: TidyProposer;

  constructor(store: SlpBrowserStore["Service"], proposer: TidyProposer) {
    this.store = store;
    this.proposer = proposer;
  }

  candidates(): Effect.Effect<ReadonlyArray<TidyCandidate>, TidyApplyError> {
    return this.store.snapshot().pipe(
      Effect.map((snapshot) =>
        snapshot.items
          .filter((item) => item.archivedAt === null && item.kind !== "folder")
          .map(candidateOf),
      ),
      Effect.mapError(fail("candidates")),
    );
  }

  propose(): Effect.Effect<TidyProposal, TidyApplyError> {
    const self = this;
    return Effect.gen(function* () {
      const candidates = yield* self.candidates();
      if (candidates.length === 0) {
        return { changes: [], proposedAt: new Date().toISOString() } satisfies TidyProposal;
      }
      return yield* self.proposer
        .propose(candidates)
        .pipe(Effect.catchCause(() => Effect.succeed(heuristicProposal(candidates))));
    }).pipe(Effect.withSpan("TidyService.propose"));
  }

  /** Applies every change in the batch, then returns the entries that reverse it. */
  apply(proposal: TidyProposal): Effect.Effect<TidyApplyResult, TidyApplyError> {
    const self = this;
    return Effect.gen(function* () {
      const snapshot = yield* self.store.snapshot().pipe(Effect.mapError(fail("apply")));
      const byId = new Map(snapshot.items.map((item) => [item.id as string, item]));
      const undo = new Map<string, TidyUndoEntry>();
      let applied = 0;

      const remember = (item: BrowserItem, createdFolderId: BrowserItemId | null = null) => {
        if (undo.has(item.id)) return;
        undo.set(item.id, {
          itemId: item.id,
          customTitle: item.customTitle,
          parentId: item.parentId,
          kind: item.kind,
          spaceId: item.spaceId,
          archived: item.archivedAt !== null,
          createdFolderId,
        });
      };

      for (const change of proposal.changes) {
        if (change._tag === "Rename") {
          const item = byId.get(change.itemId as string);
          if (item === undefined) continue;
          remember(item);
          yield* self.store
            .updateItem({ itemId: change.itemId, customTitle: change.title })
            .pipe(Effect.mapError(fail("rename")));
          applied += 1;
          continue;
        }
        if (change._tag === "Group") {
          const members = change.itemIds
            .map((itemId) => byId.get(itemId as string))
            .filter((item): item is BrowserItem => item !== undefined);
          if (members.length < 2) continue;
          const spaceId = members[0]?.spaceId ?? null;
          if (spaceId === null) continue;
          const folder = yield* self.store
            .createItem({ kind: "folder", spaceId, title: change.folderTitle })
            .pipe(Effect.mapError(fail("group")));
          for (const member of members) {
            remember(member, folder.id);
            yield* self.store
              .moveItem({ itemId: member.id, parentId: folder.id, index: 0 })
              .pipe(Effect.mapError(fail("group")));
            applied += 1;
          }
          continue;
        }
        for (const itemId of change.itemIds) {
          const item = byId.get(itemId as string);
          if (item === undefined) continue;
          remember(item);
          yield* self.store.archiveItems([itemId]).pipe(Effect.mapError(fail("archive")));
          applied += 1;
        }
      }

      return { applied, undo: [...undo.values()] } satisfies TidyApplyResult;
    }).pipe(Effect.withSpan("TidyService.apply"));
  }

  /** Reverses a batch: restores archived items, unparents grouped ones, drops the folders it made. */
  undo(entries: ReadonlyArray<TidyUndoEntry>): Effect.Effect<void, TidyApplyError> {
    const self = this;
    return Effect.gen(function* () {
      const folders = new Set<string>();
      for (const entry of entries) {
        if (entry.createdFolderId !== null) folders.add(entry.createdFolderId);
      }
      for (const entry of entries) {
        if (entry.archived) continue;
        yield* self.store.restoreItem(entry.itemId).pipe(Effect.catchCause(() => Effect.void));
        yield* self.store
          .updateItem({ itemId: entry.itemId, customTitle: entry.customTitle })
          .pipe(Effect.catchCause(() => Effect.void));
        yield* self.store
          .moveItem({ itemId: entry.itemId, parentId: entry.parentId, index: 0 })
          .pipe(Effect.catchCause(() => Effect.void));
      }
      for (const folderId of folders) {
        yield* self.store
          .deleteItems([folderId as BrowserItemId])
          .pipe(Effect.catchCause(() => Effect.void));
      }
    }).pipe(Effect.withSpan("TidyService.undo"), Effect.mapError(fail("undo")));
  }
}
