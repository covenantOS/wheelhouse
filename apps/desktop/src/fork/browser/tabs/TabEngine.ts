import { isWheelhouseGhostPartition } from "@t3tools/shared/keystonePolicy";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";

import type {
  BrowserItem,
  BrowserItemId,
  SpaceId,
  BrowserOpenRequest,
  BrowserWindowId,
  BrowserWindowState,
  CreateItemInput,
  WakeItemResult,
} from "@t3tools/contracts";
import type { PreviewTabState } from "../../../preview/Manager.ts";
import type { DesktopPreviewOpenLinkEvent } from "@t3tools/contracts";
import { PreviewManager } from "../../../preview/Manager.ts";
import { webContents } from "electron";
import {
  isGhostOrQuarantinedClosedSnapshot,
  SlpBrowserStore,
  SlpBrowserStoreError,
  type SlpBrowserStoreFailure,
} from "../store/BrowserStore.ts";
import { SlpBrowserLeaseCheck } from "../../bridge/AgentHooks.ts";
import { captureSleepState, restoreSleepState, type NavigationHistoryLike } from "./SleepWake.ts";

const tabIdForItem = (itemId: BrowserItemId): string => `slp-item-${itemId}`;

export class SlpBrowserTabError extends Schema.TaggedError<SlpBrowserTabError>()(
  "SlpBrowserTabError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

/**
 * The Electron-facing half of the tab engine. The engine's behavior (ordering, eligibility,
 * back-stack equality, cap) is verified in tests against an in-memory backend; the default layer
 * below wires it to PreviewManager + webContents.
 */
export class SlpBrowserTabBackend extends Context.Service<
  SlpBrowserTabBackend,
  {
    /** Create the manager-side tab record. The renderer's <webview> attaches afterwards. */
    readonly createTab: (tabId: string) => Effect.Effect<void, SlpBrowserTabError>;
    readonly closeTab: (tabId: string) => Effect.Effect<void, SlpBrowserTabError>;
    readonly navigate: (tabId: string, url: string) => Effect.Effect<void, SlpBrowserTabError>;
    /** The guest's navigationHistory, once the renderer's webview has attached. */
    readonly navigationHistoryFor: (
      webContentsId: number,
    ) => Effect.Effect<NavigationHistoryLike | null, SlpBrowserTabError>;
    readonly subscribeTabState: (
      listener: (tabId: string, state: PreviewTabState) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly subscribeOpenLinks: (
      listener: (event: DesktopPreviewOpenLinkEvent) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/fork/browser/tabs/TabEngine/SlpBrowserTabBackend") {}

const backendFail = (operation: string) => (cause: unknown) =>
  new SlpBrowserTabError({ operation, message: String(cause), cause });

export const SlpBrowserTabBackendLive = Layer.effect(
  SlpBrowserTabBackend,
  Effect.gen(function* () {
    const manager = yield* PreviewManager;
    return SlpBrowserTabBackend.of({
      createTab: Effect.fn("SlpBrowserTabBackend.createTab")((tabId: string) =>
        manager.createTab(tabId).pipe(Effect.mapError(backendFail("createTab"))),
      ),
      closeTab: Effect.fn("SlpBrowserTabBackend.closeTab")((tabId: string) =>
        manager.closeTab(tabId).pipe(Effect.mapError(backendFail("closeTab"))),
      ),
      navigate: Effect.fn("SlpBrowserTabBackend.navigate")((tabId: string, url: string) =>
        manager.navigate(tabId, url).pipe(Effect.mapError(backendFail("navigate"))),
      ),
      navigationHistoryFor: Effect.fn("SlpBrowserTabBackend.navigationHistoryFor")(
        (webContentsId: number) =>
          manager.awaitGuestReady(webContentsId).pipe(
            Effect.map(() => {
              const guest = webContents.fromId(webContentsId);
              return guest === undefined ? null : guest.navigationHistory;
            }),
          ),
      ),
      subscribeTabState: Effect.fn("SlpBrowserTabBackend.subscribeTabState")(
        (listener: (tabId: string, state: PreviewTabState) => void) =>
          manager.subscribeStateChanges((tabId, state) =>
            Effect.sync(() => listener(tabId, state)),
          ),
      ),
      subscribeOpenLinks: Effect.fn("SlpBrowserTabBackend.subscribeOpenLinks")(
        (listener: (event: DesktopPreviewOpenLinkEvent) => void) =>
          manager.subscribeOpenLinks((event) => Effect.sync(() => listener(event))),
      ),
    });
  }),
);

const ARCHIVE_SWEEP_INTERVAL_MS = 60_000;
const SLEEP_SWEEP_INTERVAL_MS = 30_000;

interface LiveGuest {
  readonly itemId: BrowserItemId;
  readonly tabId: string;
  readonly partition?: string | undefined;
  readonly ghost?: boolean | undefined;
  webContentsId: number | null;
  windowId: BrowserWindowId | null;
  mountedAt: number;
}

export interface WakeItemOptions {
  readonly partition?: string | undefined;
  readonly ghost?: boolean | undefined;
}

export class SlpBrowserTabs extends Context.Service<
  SlpBrowserTabs,
  {
    readonly createItem: (
      input: CreateItemInput,
    ) => Effect.Effect<BrowserItem, SlpBrowserTabError | SlpBrowserStoreFailure>;
    readonly wakeItem: (
      itemId: BrowserItemId,
      windowId?: BrowserWindowId | null,
      options?: WakeItemOptions,
    ) => Effect.Effect<WakeItemResult, SlpBrowserTabError | SlpBrowserStoreFailure>;
    readonly sleepItem: (
      itemId: BrowserItemId,
      reason?: "idle" | "manual" | "cap",
    ) => Effect.Effect<void, SlpBrowserTabError | SlpBrowserStoreFailure>;
    readonly activateItem: (input: {
      readonly windowId: BrowserWindowId;
      readonly itemId: BrowserItemId;
    }) => Effect.Effect<WakeItemResult, SlpBrowserTabError | SlpBrowserStoreFailure>;
    readonly activateSpace: (input: {
      readonly windowId: BrowserWindowId;
      readonly spaceId: import("@t3tools/contracts").SpaceId;
    }) => Effect.Effect<void, SlpBrowserStoreFailure>;
    readonly archiveItems: (
      itemIds: ReadonlyArray<BrowserItemId>,
    ) => Effect.Effect<void, SlpBrowserTabError | SlpBrowserStoreFailure>;
    readonly deleteItems: (
      itemIds: ReadonlyArray<BrowserItemId>,
    ) => Effect.Effect<ReadonlyArray<BrowserItemId>, SlpBrowserTabError | SlpBrowserStoreFailure>;
    readonly reopenClosedItem: (
      windowId: BrowserWindowId,
    ) => Effect.Effect<BrowserItem | null, SlpBrowserTabError | SlpBrowserStoreFailure>;
    readonly moveItemToWindow: (
      itemId: BrowserItemId,
      targetWindowId: BrowserWindowId,
    ) => Effect.Effect<void, SlpBrowserTabError | SlpBrowserStoreFailure>;
    readonly resetItemToPinnedUrl: (
      itemId: BrowserItemId,
    ) => Effect.Effect<void, SlpBrowserTabError | SlpBrowserStoreFailure>;
    /** Idle + archive sweeps and the per-window live-guest cap. Exposed for tests. */
    readonly runSweeps: (
      now?: number,
    ) => Effect.Effect<void, SlpBrowserTabError | SlpBrowserStoreFailure>;
    /** Wire subscriptions and start the recurring sweep fibers. Scoped so quitting ends them. */
    readonly start: () => Effect.Effect<
      void,
      SlpBrowserTabError | SlpBrowserStoreFailure,
      Scope.Scope
    >;
    readonly resolveItemForTab: (tabId: string) => BrowserItemId | undefined;
    readonly resolveItemForWebContents: (webContentsId: number) => BrowserItemId | undefined;
    readonly isLive: (itemId: BrowserItemId) => boolean;
    readonly onOpenRequest: (
      listener: (request: BrowserOpenRequest) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** Note that a window now hosts `itemId`'s guest (renderer mounted it). */
    readonly noteGuestAttached: (
      itemId: BrowserItemId,
      webContentsId: number,
      windowId: BrowserWindowId | null,
    ) => Effect.Effect<void, SlpBrowserTabError | SlpBrowserStoreFailure>;
    readonly noteGuestDetached: (
      webContentsId: number,
    ) => Effect.Effect<void, SlpBrowserStoreFailure>;
  }
>()("@t3tools/desktop/fork/browser/tabs/TabEngine/SlpBrowserTabs") {}

export const SlpBrowserTabsLive = Layer.effect(
  SlpBrowserTabs,
  Effect.gen(function* () {
    const store = yield* SlpBrowserStore;
    const backend = yield* SlpBrowserTabBackend;
    const leases = yield* SlpBrowserLeaseCheck;

    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    const liveGuests = new Map<BrowserItemId, LiveGuest>();
    const ghostPartitions = new Map<BrowserItemId, string>();
    const discardedGhostItems = new Set<BrowserItemId>();
    const itemByTabId = new Map<string, BrowserItemId>();
    const itemByWebContentsId = new Map<number, BrowserItemId>();
    const restoringGuests = new Set<BrowserItemId>();
    const lastRecordedUrl = new Map<BrowserItemId, string>();
    const faviconHosts = new Map<string, string | null>();
    const lastShownMs = new Map<BrowserItemId, number>();
    const openRequestListeners = new Set<(request: BrowserOpenRequest) => void>();
    const getItemOrNull = (itemId: BrowserItemId) =>
      store.getItem(itemId).pipe(Effect.orElseSucceed(() => null));
    const getWindowOrNull = (windowId: BrowserWindowId) =>
      store.getWindowRow(windowId).pipe(Effect.orElseSucceed(() => null));

    const selectionsByWindow = () =>
      store
        .listWindowRows()
        .pipe(
          Effect.map(
            (rows) =>
              new Map(
                rows.map((row): [BrowserWindowId, BrowserItemId | null] => [
                  row.id,
                  row.activeItemId,
                ]),
              ),
          ),
        );

    const wakeMovedSelections = Effect.fn("wakeMovedSelections")(function* (
      before: ReadonlyMap<BrowserWindowId, BrowserItemId | null>,
    ) {
      const rows = yield* store.listWindowRows();
      for (const row of rows) {
        if (row.activeItemId === null || before.get(row.id) === row.activeItemId) continue;
        yield* wakeItem(row.activeItemId, row.id).pipe(Effect.ignore);
      }
    });

    const emitOpenRequest = (request: BrowserOpenRequest): Effect.Effect<void> =>
      Effect.sync(() => {
        for (const listener of openRequestListeners) listener(request);
      });

    const liveStateFor = (guest: LiveGuest, state?: PreviewTabState | undefined) => ({
      itemId: guest.itemId,
      tabId: guest.tabId,
      windowId: guest.windowId,
      ...(guest.partition !== undefined ? { partition: guest.partition } : {}),
      ...(guest.ghost !== undefined ? { ghost: guest.ghost } : {}),
      loading: state?.navStatus.kind === "Loading",
      audible: state?.audible ?? false,
      muted: state?.audioMuted ?? false,
      canGoBack: state?.canGoBack ?? false,
      canGoForward: state?.canGoForward ?? false,
    });

    const tombstone = (itemId: BrowserItemId) => ({
      itemId,
      tabId: null,
      windowId: null,
      loading: false,
      audible: false,
      muted: false,
      canGoBack: false,
      canGoForward: false,
    });

    const recordVisit = (itemId: BrowserItemId, state: PreviewTabState) =>
      Effect.flatMap(getItemOrNull(itemId), (item) =>
        item === null ||
        item.archivedAt !== null ||
        state.navStatus.kind === "Idle" ||
        ghostPartitions.has(itemId) ||
        liveGuests.get(itemId)?.ghost === true ||
        (item.ghostPartition !== undefined && item.ghostPartition !== null)
          ? Effect.void
          : Effect.gen(function* () {
              const nav = state.navStatus as Extract<PreviewTabState["navStatus"], { url: string }>;
              const url = nav.url;
              const previous = lastRecordedUrl.get(itemId);
              const transition =
                previous === undefined ? "link" : previous === url ? "reload" : "link";
              lastRecordedUrl.set(itemId, url);
              yield* store
                .recordVisit({
                  url,
                  title: nav.title,
                  transition,
                  visitedAt: DateTime.formatIso(DateTime.nowUnsafe()),
                })
                .pipe(Effect.ignore);
            }),
      );

    const isGhostGuest = (guest: LiveGuest, item?: BrowserItem | null): boolean =>
      guest.ghost === true ||
      ghostPartitions.has(guest.itemId) ||
      (guest.partition !== undefined && isWheelhouseGhostPartition(guest.partition)) ||
      (item?.ghostPartition !== undefined && item?.ghostPartition !== null);

    const sleepGuest = Effect.fn("sleepGuest")(function* (
      guest: LiveGuest,
      options?: { readonly skipDeleteGhostItem?: boolean | undefined },
    ) {
      const itemId = guest.itemId;
      const item = yield* getItemOrNull(itemId);
      const ghost = isGhostGuest(guest, item);
      // Ephemeral Ghost tabs never persist navigation history or wake back onto a persistent profile.
      if (!ghost && guest.webContentsId !== null) {
        const history = yield* backend.navigationHistoryFor(guest.webContentsId);
        if (history !== null) {
          const sleep = captureSleepState(history);
          if (sleep !== null) {
            yield* store.saveSleepState(itemId, sleep);
          }
        }
      }
      itemByTabId.delete(guest.tabId);
      if (guest.webContentsId !== null) itemByWebContentsId.delete(guest.webContentsId);
      liveGuests.delete(itemId);
      lastRecordedUrl.delete(itemId);
      yield* backend.closeTab(guest.tabId).pipe(Effect.ignore);
      yield* store.applyLive(tombstone(itemId));
      if (ghost) {
        ghostPartitions.delete(itemId);
        discardedGhostItems.add(itemId);
        if (options?.skipDeleteGhostItem !== true && item !== null) {
          yield* store.deleteItems([itemId]).pipe(Effect.ignore);
        }
      }
    });

    const wakeItem: SlpBrowserTabs["Service"]["wakeItem"] = Effect.fn("wakeItem")(
      function* (itemId, windowId, options) {
        if (discardedGhostItems.has(itemId)) {
          return yield* new SlpBrowserTabError({
            operation: "wakeItem",
            message: `Ghost tab ${itemId} was discarded when its ephemeral session ended and cannot wake onto a persistent profile.`,
          });
        }
        const existing = liveGuests.get(itemId);
        if (existing !== undefined) {
          lastShownMs.set(itemId, DateTime.toEpochMillis(DateTime.nowUnsafe()));
          yield* store.touchItemShown(itemId);
          if (windowId != null && existing.windowId === null) {
            existing.windowId = windowId;
            yield* store.applyLive(liveStateFor(existing));
          }
          return { itemId, tabId: existing.tabId } satisfies WakeItemResult;
        }
        const item = yield* getItemOrNull(itemId);
        if (item === null || item.archivedAt !== null) {
          return yield* new SlpBrowserStoreError({
            operation: "wakeItem",
            message: `Item ${itemId} is archived or missing.`,
          });
        }
        if (item.ghostQuarantined === true) {
          return yield* new SlpBrowserTabError({
            operation: "wakeItem",
            message: `Item ${itemId} is quarantined from legacy ghost/agent provenance and cannot wake as an ordinary tab.`,
          });
        }

        const itemGhostPartition =
          item.ghostPartition !== undefined && item.ghostPartition !== null
            ? item.ghostPartition
            : undefined;
        const trackedGhostPartition = ghostPartitions.get(itemId);
        const requestedGhost =
          options?.ghost === true ||
          itemGhostPartition !== undefined ||
          trackedGhostPartition !== undefined ||
          (options?.partition !== undefined && isWheelhouseGhostPartition(options.partition));

        let resolvedPartition = options?.partition;
        let resolvedGhost = options?.ghost;
        if (requestedGhost) {
          const ghostPartition = trackedGhostPartition ?? itemGhostPartition ?? options?.partition;
          if (ghostPartition === undefined || !isWheelhouseGhostPartition(ghostPartition)) {
            return yield* new SlpBrowserTabError({
              operation: "wakeItem",
              message: `Ghost tab ${itemId} requires a valid ephemeral ghost-* partition and cannot fall back to a persistent profile.`,
            });
          }
          resolvedPartition = ghostPartition;
          resolvedGhost = true;
          ghostPartitions.set(itemId, ghostPartition);
        }

        const sleep = requestedGhost
          ? null
          : yield* store.getSleepState(itemId).pipe(Effect.orElseSucceed(() => null));
        const tabId = tabIdForItem(itemId);
        const guest: LiveGuest = {
          itemId,
          tabId,
          ...(resolvedPartition !== undefined ? { partition: resolvedPartition } : {}),
          ...(resolvedGhost !== undefined ? { ghost: resolvedGhost } : {}),
          webContentsId: null,
          windowId: windowId ?? null,
          mountedAt: DateTime.toEpochMillis(DateTime.nowUnsafe()),
        };
        liveGuests.set(itemId, guest);
        itemByTabId.set(tabId, itemId);
        lastShownMs.set(itemId, DateTime.toEpochMillis(DateTime.nowUnsafe()));
        yield* backend.createTab(tabId);
        // The guest may attach later (async webview mount). When a sleep snapshot exists the
        // restore lands in noteGuestAttached once we have a real webContents.
        if (sleep !== null) restoringGuests.add(itemId);
        yield* store.touchItemShown(itemId);
        yield* store.applyLive(liveStateFor(guest));
        return { itemId, tabId } satisfies WakeItemResult;
      },
    );

    const sleepItem: SlpBrowserTabs["Service"]["sleepItem"] = Effect.fn("sleepItem")(
      function* (itemId) {
        const guest = liveGuests.get(itemId);
        if (guest === undefined) return;
        yield* sleepGuest(guest);
      },
    );

    const sleepEligible = (item: BrowserItem, guest: LiveGuest, now: number) => {
      if (item.keepAwake) return false;
      if (leases.isItemLeased(item.id)) return false;
      const state = liveStateFor(guest);
      if (state.audible || state.loading) return false;
      const lastShown = lastShownMs.get(item.id) ?? guest.mountedAt;
      return lastShown <= now;
    };

    const enforceCap = Effect.fn("enforceCap")(function* (
      windows: ReadonlyArray<BrowserWindowState>,
    ) {
      const settings = yield* store.getSettings();
      const cap = settings.maxLiveTabsPerWindow;
      for (const window of windows) {
        const mounted = [...liveGuests.values()].filter(
          (guest) => guest.windowId === window.id && guest.webContentsId !== null,
        );
        let over = mounted.length - cap;
        if (over <= 0) continue;
        const candidates = mounted
          .filter((guest) => guest.itemId !== window.activeItemId)
          .sort((a, b) => (lastShownMs.get(a.itemId) ?? 0) - (lastShownMs.get(b.itemId) ?? 0));
        for (const guest of candidates) {
          if (over <= 0) break;
          const item = yield* getItemOrNull(guest.itemId);
          if (item === null || item.keepAwake || leases.isItemLeased(item.id)) continue;
          yield* sleepGuest(guest);
          over -= 1;
        }
      }
    });

    const runSweeps: SlpBrowserTabs["Service"]["runSweeps"] = Effect.fn("runSweeps")(function* (
      now?: number,
    ) {
      const at = now ?? DateTime.toEpochMillis(DateTime.nowUnsafe());
      const selectionsBefore = yield* selectionsByWindow();
      const archived = yield* store.archiveSweep(DateTime.formatIso(DateTime.makeUnsafe(at)));
      if (archived.length > 0) yield* wakeMovedSelections(selectionsBefore);
      const settings = yield* store.getSettings();
      const windows = yield* store.listWindowRows();
      const activeItemIds = new Set(
        windows
          .map((window) => window.activeItemId)
          .filter((id): id is BrowserItemId => id !== null),
      );
      const threshold = at - settings.sleepAfterMs;
      for (const [itemId, guest] of liveGuests) {
        if (guest.webContentsId === null) continue;
        if (activeItemIds.has(itemId)) continue;
        const item = yield* getItemOrNull(itemId);
        if (item === null || item.archivedAt !== null) continue;
        if (!sleepEligible(item, guest, threshold)) continue;
        yield* sleepGuest(guest);
      }
      yield* enforceCap(windows);
    });

    const handleTabState = Effect.fn("handleTabState")(function* (
      tabId: string,
      state: PreviewTabState,
    ) {
      const itemId = itemByTabId.get(tabId);
      if (itemId === undefined) return;
      const guest = liveGuests.get(itemId);
      if (guest === undefined) return;
      const wasAttached = guest.webContentsId !== null;
      if (!wasAttached && state.webContentsId !== null) {
        guest.webContentsId = state.webContentsId;
        itemByWebContentsId.set(state.webContentsId, itemId);
        if (restoringGuests.has(itemId)) {
          const sleep = yield* store.getSleepState(itemId).pipe(Effect.orElseSucceed(() => null));
          if (sleep !== null) {
            const history = yield* backend.navigationHistoryFor(state.webContentsId);
            if (history !== null) {
              yield* Effect.promise(() => restoreSleepState(history, sleep));
              yield* store.saveSleepState(itemId, null).pipe(Effect.ignore);
            }
          }
          // Skip history recording for the first navStatus after restore (it replays old entries).
          restoringGuests.delete(itemId);
          yield* store.applyLive(liveStateFor(guest, state));
          return;
        }
      } else if (state.webContentsId === null && wasAttached) {
        itemByWebContentsId.delete(guest.webContentsId!);
        guest.webContentsId = null;
      }
      yield* store.applyLive(liveStateFor(guest, state));
      const nav = state.navStatus;
      if (nav.kind === "Loading" || nav.kind === "Success" || nav.kind === "LoadFailed") {
        const url = nav.url;
        if (
          url.length > 0 &&
          url !== lastRecordedUrl.get(itemId) &&
          !restoringGuests.has(itemId) &&
          (nav.kind === "Success" || lastRecordedUrl.get(itemId) === undefined)
        ) {
          yield* recordVisit(itemId, state);
        }
        // Keep the persisted item title/url fresh for the snapshot + archive sweep.
        if (nav.kind === "Success") {
          yield* store
            .updateItemLive(itemId, {
              url,
              title: nav.title,
              ...faviconPatch(faviconHosts, itemId, url, state.favicon?.dataUrl ?? null),
            })
            .pipe(Effect.ignore);
        }
      }
    });

    const handleOpenLink = Effect.fn("handleOpenLink")(function* (
      event: DesktopPreviewOpenLinkEvent,
    ) {
      const itemId = itemByTabId.get(event.tabId);
      const item = itemId !== undefined ? yield* getItemOrNull(itemId) : null;
      // Plain target=_blank from a browser guest becomes a today tab, not an Electron window.
      // Never spawn persistent today tabs from ephemeral Ghost tabs.
      if (
        item === null ||
        item.spaceId === null ||
        ghostPartitions.has(item.id) ||
        liveGuests.get(item.id)?.ghost === true ||
        (item.ghostPartition !== undefined && item.ghostPartition !== null)
      ) {
        return;
      }
      const space = yield* store.getSpace(item.spaceId).pipe(Effect.orElseSucceed(() => null));
      const windowId = liveGuests.get(item.id)?.windowId ?? null;
      const url = event.url;
      // Links out of a pinned tab open as Peek; ordinary ones land as today tabs.
      const disposition = item.kind === "pinned" ? "peek" : "today";
      if (disposition === "peek" && windowId !== null && space !== null) {
        yield* emitOpenRequest({
          windowId,
          url,
          disposition,
          sourceItemId: item.id,
          profileId: space.profileId,
        });
        return;
      }
      const created = yield* store.createItem({
        spaceId: item.spaceId,
        kind: "today",
        url,
        title: url,
        openerItemId: item.id,
      });
      if (windowId !== null && !event.background) {
        yield* store.patchWindowRow(windowId, { activeItemId: created.id });
      }
      if (windowId !== null && space !== null) {
        yield* emitOpenRequest({
          windowId,
          url,
          disposition,
          sourceItemId: item.id,
          profileId: space.profileId,
        });
      }
    });

    const service: SlpBrowserTabs["Service"] = {
      createItem: Effect.fn("createItem")(function* (input: CreateItemInput) {
        const item = yield* store.createItem(input);
        if (input.activateInWindowId !== undefined) {
          yield* service.activateItem({ windowId: input.activateInWindowId, itemId: item.id });
        }
        return item;
      }),
      wakeItem,
      sleepItem,
      activateItem: Effect.fn("activateItem")(function* ({
        windowId,
        itemId,
      }: {
        windowId: BrowserWindowId;
        itemId: BrowserItemId;
      }) {
        if (discardedGhostItems.has(itemId)) {
          return yield* new SlpBrowserTabError({
            operation: "activateItem",
            message: `Ghost tab ${itemId} was discarded when its ephemeral session ended.`,
          });
        }
        const item = yield* getItemOrNull(itemId);
        if (item === null) {
          return yield* new SlpBrowserStoreError({
            operation: "activateItem",
            message: `Item ${itemId} not found.`,
          });
        }
        if (item.ghostQuarantined === true) {
          return yield* new SlpBrowserTabError({
            operation: "activateItem",
            message: `Item ${itemId} is quarantined from legacy ghost/agent provenance and cannot wake as an ordinary tab.`,
          });
        }
        const ghostPartition =
          ghostPartitions.get(itemId) ??
          (item.ghostPartition !== undefined && item.ghostPartition !== null
            ? item.ghostPartition
            : undefined);
        const row = yield* getWindowOrNull(windowId);
        yield* store.patchWindowRow(windowId, {
          activeItemId: itemId,
          ...(item.spaceId !== null
            ? { activeSpaceId: item.spaceId }
            : row !== null
              ? { activeSpaceId: row.activeSpaceId }
              : {}),
        });
        return yield* wakeItem(
          itemId,
          windowId,
          ghostPartition !== undefined ? { partition: ghostPartition, ghost: true } : undefined,
        );
      }),
      activateSpace: Effect.fn("activateSpace")(function* ({
        windowId,
        spaceId,
      }: {
        windowId: BrowserWindowId;
        spaceId: SpaceId;
      }) {
        yield* Effect.asVoid(
          store.patchWindowRow(windowId, { activeSpaceId: spaceId, activeItemId: null }),
        );
      }),
      archiveItems: Effect.fn("archiveItems")(function* (itemIds: ReadonlyArray<BrowserItemId>) {
        const selectionsBefore = yield* selectionsByWindow();
        const regularIds: BrowserItemId[] = [];
        for (const itemId of itemIds) {
          const item = yield* getItemOrNull(itemId);
          const guest = liveGuests.get(itemId);
          const isGhost =
            ghostPartitions.has(itemId) ||
            (guest !== undefined && isGhostGuest(guest, item)) ||
            (item?.ghostPartition !== undefined && item?.ghostPartition !== null);
          if (guest !== undefined) {
            yield* sleepGuest(guest);
          } else if (isGhost) {
            ghostPartitions.delete(itemId);
            discardedGhostItems.add(itemId);
            yield* store.deleteItems([itemId]).pipe(Effect.ignore);
          }
          if (!isGhost) {
            regularIds.push(itemId);
          }
        }
        if (regularIds.length > 0) {
          yield* store.archiveItems(regularIds);
        }
        yield* wakeMovedSelections(selectionsBefore);
      }),
      deleteItems: Effect.fn("deleteItems")(function* (itemIds: ReadonlyArray<BrowserItemId>) {
        const selectionsBefore = yield* selectionsByWindow();
        for (const itemId of itemIds) {
          const item = yield* getItemOrNull(itemId);
          const guest = liveGuests.get(itemId);
          const isGhost =
            ghostPartitions.has(itemId) ||
            (guest !== undefined && isGhostGuest(guest, item)) ||
            (item?.ghostPartition !== undefined && item?.ghostPartition !== null);
          if (guest !== undefined) {
            yield* sleepGuest(guest, { skipDeleteGhostItem: true });
          } else if (isGhost) {
            ghostPartitions.delete(itemId);
            discardedGhostItems.add(itemId);
          }
        }
        const deleted = yield* store.deleteItems(itemIds);
        yield* wakeMovedSelections(selectionsBefore);
        return deleted;
      }),
      reopenClosedItem: Effect.fn("reopenClosedItem")(function* (windowId: BrowserWindowId) {
        const row = yield* getWindowOrNull(windowId);
        if (row === null || row.activeSpaceId === null) return null;
        let snapshot = yield* store.popClosedItem(row.activeSpaceId);
        while (snapshot !== null && isGhostOrQuarantinedClosedSnapshot(snapshot)) {
          snapshot = yield* store.popClosedItem(row.activeSpaceId);
        }
        if (snapshot === null) return null;
        const item = yield* store.createItem({
          spaceId: row.activeSpaceId,
          kind: "today",
          url: snapshot.url,
          title: snapshot.title,
          customTitle: snapshot.customTitle ?? undefined,
        });
        yield* store.patchWindowRow(windowId, { activeItemId: item.id });
        yield* wakeItem(item.id, windowId);
        return item;
      }),
      moveItemToWindow: Effect.fn("moveItemToWindow")(function* (
        itemId: BrowserItemId,
        targetWindowId: BrowserWindowId,
      ) {
        const target = yield* getWindowOrNull(targetWindowId);
        if (target === null) {
          return yield* new SlpBrowserStoreError({
            operation: "moveItemToWindow",
            message: `Window ${targetWindowId} not found.`,
          });
        }
        const guest = liveGuests.get(itemId);
        if (guest !== undefined) guest.windowId = targetWindowId;
        yield* store.applyLive(guest !== undefined ? liveStateFor(guest) : tombstone(itemId));
        yield* store.patchWindowRow(targetWindowId, { activeItemId: itemId });
      }),
      resetItemToPinnedUrl: Effect.fn("resetItemToPinnedUrl")(function* (itemId: BrowserItemId) {
        const item = yield* getItemOrNull(itemId);
        if (item === null || item.pinnedUrl === null) {
          return yield* new SlpBrowserStoreError({
            operation: "resetItemToPinnedUrl",
            message: `Item ${itemId} has no pinned URL.`,
          });
        }
        const guest = liveGuests.get(itemId);
        if (guest !== undefined && guest.webContentsId !== null) {
          lastRecordedUrl.set(itemId, item.pinnedUrl);
          yield* backend.navigate(guest.tabId, item.pinnedUrl);
        }
        yield* store.updateItemLive(itemId, { url: item.pinnedUrl });
      }),
      runSweeps,
      start: Effect.fn("start")(function* () {
        yield* backend.subscribeTabState((tabId, state) => {
          runFork(Effect.ignore(handleTabState(tabId, state)));
        });
        yield* backend.subscribeOpenLinks((event) => {
          runFork(Effect.ignore(handleOpenLink(event)));
        });
        yield* Effect.forkScoped(
          runSweeps().pipe(
            Effect.ignore,
            Effect.repeat(Schedule.spaced(ARCHIVE_SWEEP_INTERVAL_MS)),
          ),
        );
        yield* Effect.forkScoped(
          store
            .flush()
            .pipe(Effect.ignore, Effect.repeat(Schedule.spaced(SLEEP_SWEEP_INTERVAL_MS))),
        );
      }),
      resolveItemForTab: (tabId) => itemByTabId.get(tabId),
      resolveItemForWebContents: (webContentsId) => itemByWebContentsId.get(webContentsId),
      isLive: (itemId) => liveGuests.has(itemId),
      onOpenRequest: (listener) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            openRequestListeners.add(listener);
          }),
          () => Effect.sync(() => openRequestListeners.delete(listener)),
        ).pipe(Effect.asVoid),
      noteGuestAttached: Effect.fn("noteGuestAttached")(function* (
        itemId: BrowserItemId,
        webContentsId: number,
        windowId: BrowserWindowId | null,
      ) {
        const guest = liveGuests.get(itemId);
        if (guest === undefined) return;
        guest.webContentsId = webContentsId;
        if (windowId !== null) guest.windowId = windowId;
        itemByWebContentsId.set(webContentsId, itemId);
        yield* store.applyLive(liveStateFor(guest));
      }),
      noteGuestDetached: Effect.fn("noteGuestDetached")(function* (webContentsId: number) {
        const itemId = itemByWebContentsId.get(webContentsId);
        if (itemId === undefined) return;
        const guest = liveGuests.get(itemId);
        if (guest !== undefined) guest.webContentsId = null;
        itemByWebContentsId.delete(webContentsId);
        yield* store.applyLive(tombstone(itemId));
      }),
    };
    return service;
  }),
);

export type { NavigationHistoryLike };

const urlHost = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

/**
 * Keeps an item's known favicon while its page loads on the same host, so rows never flash a
 * placeholder; a new favicon replaces it, and a different host without one clears it.
 */
export const faviconPatch = (
  faviconHosts: Map<string, string | null>,
  itemId: string,
  url: string,
  favicon: string | null,
): { readonly faviconUrl?: string | null } => {
  const host = urlHost(url);
  if (favicon !== null) {
    faviconHosts.set(itemId, host);
    return { faviconUrl: favicon };
  }
  const known = faviconHosts.get(itemId);
  if (known === undefined || known === host) return {};
  faviconHosts.delete(itemId);
  return { faviconUrl: null };
};
