/**
 * Wheelhouse fork contract: the browser store, windows, agent leases, the `browser_*` tool
 * schemas, the `browser-tab` composer context record, and the renderer bridge with its IPC
 * channels. Every schema here encodes to itself (no transformations), so IPC payloads are the
 * decoded values and the main process can validate them with `Schema.decodeUnknown*`.
 */
import { Effect, Schema } from "effect";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { BrowserProfile, BrowserProfileId, BrowserProfileName } from "../browserProfile.ts";
import { ComposerContextId, COMPOSER_CONTEXT_LABEL_MAX_CHARS } from "../composerContext.ts";
import { PreviewTabId } from "../preview.ts";
import {
  PreviewAutomationActInput,
  PreviewAutomationDialogInput,
  PreviewAutomationEvaluateInput,
  PreviewAutomationNavigateInput,
  PreviewAutomationOpenInput,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationRecordingStatus,
  PreviewAutomationSelectResult,
  PreviewAutomationSnapshot,
  PreviewAutomationSnapshotMetadata,
  PreviewAutomationStatus,
  PreviewAutomationTabTargetInput,
  PreviewAutomationWaitForInput,
} from "../previewAutomation.ts";
import { ProviderInstanceId } from "../providerInstance.ts";
import {
  SLP_BROWSER_CONTRACT_VERSION,
  SLP_BROWSER_EVENT_CHANNELS,
  SLP_BROWSER_INVOKE_CHANNELS,
  type SlpBrowserChannel,
  type SlpBrowserEventListenerName,
} from "./browserChannels.ts";

export * from "./browserChannels.ts";

/** @public */
export const BROWSER_URL_MAX_LENGTH = 8_192;
/** @public */
export const BROWSER_TITLE_MAX_LENGTH = 512;
/** @public */
export const BROWSER_FAVICON_MAX_LENGTH = 65_536;
/** @public */
export const BROWSER_SPACE_NAME_MAX_LENGTH = 64;
/** @public */
export const BROWSER_SPACE_MAX_COUNT = 64;
/** @public */
export const BROWSER_SPLIT_MIN_PANES = 2;
/** @public */
export const BROWSER_SPLIT_MAX_PANES = 4;
/** @public */
export const BROWSER_SLEEP_HISTORY_MAX_ENTRIES = 200;
/** @public */
export const BROWSER_HISTORY_SEARCH_MAX_RESULTS = 200;
/** @public */
export const BROWSER_AUDIT_MAX_ROWS = 500;

/** @public */
export const BROWSER_SIDEBAR_DEFAULT_WIDTH = 240;
/** @public */
export const BROWSER_SIDEBAR_MIN_WIDTH = 180;
/** @public */
export const BROWSER_SIDEBAR_MAX_WIDTH = 480;
/** @public */
export const BROWSER_PANEL_DEFAULT_WIDTH = 420;
/** @public */
export const BROWSER_PANEL_MIN_WIDTH = 340;
/** @public */
export const BROWSER_PANEL_MAX_WIDTH = 960;
/** @public */
export const LITTLE_WINDOW_DEFAULT_SIZE = { width: 900, height: 640 } as const;
/** @public */
export const PEEK_CONTENT_FRACTION = 0.86;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * Arc's archive choices for today tabs: 12 hours, 24 hours, 7 days, 30 days.
 * @public
 */
export const BROWSER_ARCHIVE_AFTER_MS_OPTIONS = [
  43_200_000, 86_400_000, 604_800_000, 2_592_000_000,
] as const;
/** @public */
export const DEFAULT_BROWSER_ARCHIVE_AFTER_MS = 43_200_000;
/** @public */
export const DEFAULT_BROWSER_SLEEP_AFTER_MS = 30 * MINUTE_MS;
/** @public */
export const DEFAULT_BROWSER_MAX_LIVE_TABS_PER_WINDOW = 40;
/**
 * How long after agent input a tab still counts as agent-driven (DesktopBrowserHost AGENT_INPUT_WINDOW_MS).
 * @public
 */
export const AGENT_DRIVING_WINDOW_MS = 5_000;
/**
 * Stop must revoke a lease within this budget.
 * @public
 */
export const AGENT_STOP_BUDGET_MS = 500;

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const makeBrowserId = <Brand extends string>(brand: Parameters<typeof Schema.brand<Brand>>[0]) =>
  TrimmedNonEmptyString.check(Schema.isMaxLength(64), Schema.isPattern(ID_PATTERN)).pipe(
    Schema.brand<Brand>(brand),
  );

export const SpaceId = makeBrowserId("SpaceId");
export type SpaceId = typeof SpaceId.Type;
export const BrowserItemId = makeBrowserId("BrowserItemId");
export type BrowserItemId = typeof BrowserItemId.Type;
export const SplitId = makeBrowserId("SplitId");
export type SplitId = typeof SplitId.Type;
export const BrowserWindowId = makeBrowserId("BrowserWindowId");
export type BrowserWindowId = typeof BrowserWindowId.Type;
export const AgentLeaseId = makeBrowserId("AgentLeaseId");
export type AgentLeaseId = typeof AgentLeaseId.Type;
export const AgentRequestId = makeBrowserId("AgentRequestId");
export type AgentRequestId = typeof AgentRequestId.Type;
export const CredentialId = makeBrowserId("CredentialId");
export type CredentialId = typeof CredentialId.Type;

export const BrowserUrl = TrimmedNonEmptyString.check(Schema.isMaxLength(BROWSER_URL_MAX_LENGTH));
export type BrowserUrl = typeof BrowserUrl.Type;
export const BrowserTitle = Schema.String.check(Schema.isMaxLength(BROWSER_TITLE_MAX_LENGTH));
/** An `https:` icon URL or a `data:` URL captured from the page. */
export const BrowserFavicon = Schema.String.check(Schema.isMaxLength(BROWSER_FAVICON_MAX_LENGTH));
/** Scheme, host and port only, such as `https://mail.google.com`. Never a path or query. */
export const BrowserOrigin = TrimmedNonEmptyString.check(Schema.isMaxLength(2_048));

export const SearchEngine = Schema.Literals(["google", "bing", "duckduckgo", "kagi", "brave"]);
export type SearchEngine = typeof SearchEngine.Type;
/** @public */
export const DEFAULT_SEARCH_ENGINE: SearchEngine = "google";

export const ArchiveAfterMs = Schema.Literals(BROWSER_ARCHIVE_AFTER_MS_OPTIONS);
export type ArchiveAfterMs = typeof ArchiveAfterMs.Type;

export const SpaceName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(BROWSER_SPACE_NAME_MAX_LENGTH),
);
/** An emoji or an icon name from the shell's icon set. */
export const SpaceIcon = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export const SpaceColor = TrimmedNonEmptyString.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/));

/**
 * A space is UI; its `profileId` is the T3 browser profile (cookie jar) its tabs open in.
 * Spaces share the built-in `default` profile unless switched to a separate one.
 */
export const Space = Schema.Struct({
  id: SpaceId,
  name: SpaceName,
  icon: Schema.NullOr(SpaceIcon),
  color: Schema.NullOr(SpaceColor),
  profileId: BrowserProfileId,
  /** Sort key; the store assigns it. Reorder with `moveSpace`. */
  position: Schema.Finite,
  archiveAfterMs: ArchiveAfterMs,
  searchEngine: SearchEngine,
  createdAt: IsoDateTime,
});
export type Space = typeof Space.Type;

/**
 * `favorite`: a profile's icon grid (spaceId null, profileId set). `pinned` persists in a space;
 * `folder` nests pinned items; `today` tabs archive after `archiveAfterMs`. `app`: a pinned web app
 * on the apps rail. `agent`: a durable agent background tab.
 * @public
 */
export const BROWSER_ITEM_KINDS = [
  "favorite",
  "pinned",
  "folder",
  "today",
  "app",
  "agent",
] as const;
export const BrowserItemKind = Schema.Literals(BROWSER_ITEM_KINDS);
export type BrowserItemKind = typeof BrowserItemKind.Type;

/** An Arc live folder: the sidebar folder fills itself from a provider query. */
export const BrowserLiveFolder = Schema.Struct({
  provider: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
});
export type BrowserLiveFolder = typeof BrowserLiveFolder.Type;

export const BrowserItem = Schema.Struct({
  id: BrowserItemId,
  kind: BrowserItemKind,
  /** Null only for favorites. */
  spaceId: Schema.NullOr(SpaceId),
  /** Favorites only: the profile whose favorites grid shows this item. Null for other kinds. */
  profileId: Schema.NullOr(BrowserProfileId),
  /** Folders only: set when the folder is an Arc live folder. */
  liveFolder: Schema.NullOr(BrowserLiveFolder),
  /** A folder in the same space; null at the top level. */
  parentId: Schema.NullOr(BrowserItemId),
  /** Sort key among siblings; the store assigns it. Reorder with `moveItem`. */
  position: Schema.Finite,
  /** Current page. Null for folders and for a new tab that has not navigated. */
  url: Schema.NullOr(BrowserUrl),
  /** Live page title. */
  title: BrowserTitle,
  /** The user's rename; shown instead of `title` when set. Folders use it as their name. */
  customTitle: Schema.NullOr(BrowserTitle),
  faviconUrl: Schema.NullOr(BrowserFavicon),
  /** Favorites and pinned items return here on "reset". Null for today tabs and folders. */
  pinnedUrl: Schema.NullOr(BrowserUrl),
  keepAwake: Schema.Boolean,
  /** Folders only. */
  collapsed: Schema.Boolean,
  /** The item that opened this one, for placement after it. */
  openerItemId: Schema.NullOr(BrowserItemId),
  createdAt: IsoDateTime,
  lastShownAt: Schema.NullOr(IsoDateTime),
  /** Set when a today tab is archived; archived items leave the sidebar but stay searchable. */
  archivedAt: Schema.NullOr(IsoDateTime),
  /** Non-persistent ephemeral partition for Ghost tabs; purged on sleep and restart. */
  ghostPartition: Schema.optional(Schema.NullOr(Schema.String)),
  /** Quarantined legacy row with ambiguous ghost/agent provenance; preserved without auto-wake or reopen. */
  ghostQuarantined: Schema.optional(Schema.Boolean),
});
export type BrowserItem = typeof BrowserItem.Type;

export const SplitLayout = Schema.Literals(["row", "column", "grid"]);
export type SplitLayout = typeof SplitLayout.Type;

const SplitFraction = Schema.Finite.check(Schema.isBetween({ minimum: 0.05, maximum: 0.95 }));

/**
 * Two to four tab items shown side by side, one sidebar row. `row` and `column` carry one
 * fraction per pane (summing to 1); `grid` carries two: the left column width and the top row
 * height.
 */
export const Split = Schema.Struct({
  id: SplitId,
  spaceId: SpaceId,
  layout: SplitLayout,
  paneItemIds: Schema.Array(BrowserItemId).check(
    Schema.isMinLength(BROWSER_SPLIT_MIN_PANES),
    Schema.isMaxLength(BROWSER_SPLIT_MAX_PANES),
  ),
  ratios: Schema.Array(SplitFraction).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(BROWSER_SPLIT_MAX_PANES),
  ),
}).check(
  Schema.makeFilter((split) => {
    if (new Set(split.paneItemIds).size !== split.paneItemIds.length) {
      return "A split cannot show the same item twice.";
    }
    if (split.layout === "grid") {
      return split.ratios.length === 2 || "A grid split has two ratios.";
    }
    if (split.ratios.length !== split.paneItemIds.length) {
      return "A row or column split has one ratio per pane.";
    }
    const sum = split.ratios.reduce((total, ratio) => total + ratio, 0);
    return Math.abs(sum - 1) < 0.001 || "Split ratios must sum to 1.";
  }),
);
export type Split = typeof Split.Type;

/** One back-stack entry, as Electron's `navigationHistory.getAllEntries()` returns it. */
export const BrowserNavigationEntry = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(BROWSER_URL_MAX_LENGTH)),
  title: Schema.String.check(Schema.isMaxLength(BROWSER_TITLE_MAX_LENGTH)),
  pageState: Schema.optional(Schema.String),
});
export type BrowserNavigationEntry = typeof BrowserNavigationEntry.Type;

/** What a sleeping tab keeps so waking restores its back stack (`navigationHistory.restore`). */
export const BrowserTabSleepState = Schema.Struct({
  entries: Schema.Array(BrowserNavigationEntry).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(BROWSER_SLEEP_HISTORY_MAX_ENTRIES),
  ),
  index: NonNegativeInt,
}).check(
  Schema.makeFilter(
    (state) => state.index < state.entries.length || "index must point at an entry.",
  ),
);
export type BrowserTabSleepState = typeof BrowserTabSleepState.Type;

export const BrowserItemLiveState = Schema.Struct({
  itemId: BrowserItemId,
  /** The T3 desktop preview tab id while a guest is mounted; null while asleep. */
  tabId: Schema.NullOr(PreviewTabId),
  /** The window whose host layer owns the guest. */
  windowId: Schema.NullOr(BrowserWindowId),
  partition: Schema.optional(Schema.String),
  ghost: Schema.optional(Schema.Boolean),
  loading: Schema.Boolean,
  audible: Schema.Boolean,
  muted: Schema.Boolean,
  canGoBack: Schema.Boolean,
  canGoForward: Schema.Boolean,
});
export type BrowserItemLiveState = typeof BrowserItemLiveState.Type;

export const BrowserWindowKind = Schema.Literals(["browser", "little", "mission"]);
export type BrowserWindowKind = typeof BrowserWindowKind.Type;

export const BrowserWindowBounds = Schema.Struct({
  x: Schema.Int,
  y: Schema.Int,
  width: PositiveInt,
  height: PositiveInt,
});
export type BrowserWindowBounds = typeof BrowserWindowBounds.Type;

export const BrowserThreadRef = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type BrowserThreadRef = typeof BrowserThreadRef.Type;

export const BrowserWindowState = Schema.Struct({
  id: BrowserWindowId,
  kind: BrowserWindowKind,
  bounds: Schema.NullOr(BrowserWindowBounds),
  maximized: Schema.Boolean,
  activeSpaceId: Schema.NullOr(SpaceId),
  /** The item shown; a Little window shows exactly one item. */
  activeItemId: Schema.NullOr(BrowserItemId),
  sidebarWidth: Schema.Int.check(
    Schema.isBetween({ minimum: BROWSER_SIDEBAR_MIN_WIDTH, maximum: BROWSER_SIDEBAR_MAX_WIDTH }),
  ),
  sidebarCollapsed: Schema.Boolean,
  panelOpen: Schema.Boolean,
  panelWidth: Schema.Int.check(
    Schema.isBetween({ minimum: BROWSER_PANEL_MIN_WIDTH, maximum: BROWSER_PANEL_MAX_WIDTH }),
  ),
  /** The agent panel's thread in this window. */
  panelThread: Schema.NullOr(BrowserThreadRef),
});
export type BrowserWindowState = typeof BrowserWindowState.Type;

export const BrowserStoreSnapshot = Schema.Struct({
  /** Increments on every committed change; events carry the revision they produce. */
  revision: NonNegativeInt,
  spaces: Schema.Array(Space),
  /** Archived items are left out; find them with `searchArchivedItems`. */
  items: Schema.Array(BrowserItem),
  splits: Schema.Array(Split),
  windows: Schema.Array(BrowserWindowState),
  live: Schema.Array(BrowserItemLiveState),
});
export type BrowserStoreSnapshot = typeof BrowserStoreSnapshot.Type;

export const BrowserStoreChange = Schema.Union([
  Schema.TaggedStruct("SpacesUpserted", { spaces: Schema.Array(Space) }),
  Schema.TaggedStruct("SpacesRemoved", { spaceIds: Schema.Array(SpaceId) }),
  Schema.TaggedStruct("ItemsUpserted", { items: Schema.Array(BrowserItem) }),
  /** Deleted or archived; either way the sidebar drops them. */
  Schema.TaggedStruct("ItemsRemoved", { itemIds: Schema.Array(BrowserItemId) }),
  Schema.TaggedStruct("SplitsUpserted", { splits: Schema.Array(Split) }),
  Schema.TaggedStruct("SplitsRemoved", { splitIds: Schema.Array(SplitId) }),
  Schema.TaggedStruct("WindowsUpserted", { windows: Schema.Array(BrowserWindowState) }),
  Schema.TaggedStruct("WindowsRemoved", { windowIds: Schema.Array(BrowserWindowId) }),
  Schema.TaggedStruct("LiveUpserted", { live: Schema.Array(BrowserItemLiveState) }),
]);
export type BrowserStoreChange = typeof BrowserStoreChange.Type;

/** One commit. A client whose revision is not `revision - 1` reloads with `getSnapshot`. */
export const BrowserStoreEvent = Schema.Struct({
  revision: PositiveInt,
  changes: Schema.Array(BrowserStoreChange),
});
export type BrowserStoreEvent = typeof BrowserStoreEvent.Type;

export const CreateSpaceInput = Schema.Struct({
  /** Default: the store mints one. Pass the record's own id when restoring a synced space. */
  id: Schema.optional(SpaceId),
  name: SpaceName,
  icon: Schema.optional(Schema.NullOr(SpaceIcon)),
  color: Schema.optional(Schema.NullOr(SpaceColor)),
  /** Default: the built-in `default` profile. */
  profileId: Schema.optional(BrowserProfileId),
  archiveAfterMs: Schema.optional(ArchiveAfterMs),
  searchEngine: Schema.optional(SearchEngine),
  /** Default: last. */
  index: Schema.optional(NonNegativeInt),
});
export type CreateSpaceInput = typeof CreateSpaceInput.Type;

export const UpdateSpaceInput = Schema.Struct({
  spaceId: SpaceId,
  name: Schema.optional(SpaceName),
  icon: Schema.optional(Schema.NullOr(SpaceIcon)),
  color: Schema.optional(Schema.NullOr(SpaceColor)),
  profileId: Schema.optional(BrowserProfileId),
  archiveAfterMs: Schema.optional(ArchiveAfterMs),
  searchEngine: Schema.optional(SearchEngine),
});
export type UpdateSpaceInput = typeof UpdateSpaceInput.Type;

export const DeleteSpaceInput = Schema.Struct({
  spaceId: SpaceId,
  /** Move pinned and today items here; omitted deletes them. */
  moveItemsTo: Schema.optional(SpaceId),
});
export type DeleteSpaceInput = typeof DeleteSpaceInput.Type;

export const MoveSpaceInput = Schema.Struct({ spaceId: SpaceId, index: NonNegativeInt });
export type MoveSpaceInput = typeof MoveSpaceInput.Type;

/** Gives the space a new persistent T3 profile of its own and switches it there. */
export const SeparateSpaceProfileInput = Schema.Struct({
  spaceId: SpaceId,
  profileName: Schema.optional(BrowserProfileName),
});
export type SeparateSpaceProfileInput = typeof SeparateSpaceProfileInput.Type;

export const CreateItemInput = Schema.Struct({
  /** Default: the store mints one. Pass the record's own id when restoring a synced item. */
  id: Schema.optional(BrowserItemId),
  kind: BrowserItemKind,
  /** Required for every kind except `favorite`. */
  spaceId: Schema.optional(SpaceId),
  /** Favorites only: whose favorites grid. Default: the `default` profile. */
  profileId: Schema.optional(BrowserProfileId),
  /** Folders only. */
  liveFolder: Schema.optional(BrowserLiveFolder),
  parentId: Schema.optional(BrowserItemId),
  url: Schema.optional(BrowserUrl),
  title: Schema.optional(BrowserTitle),
  customTitle: Schema.optional(BrowserTitle),
  openerItemId: Schema.optional(BrowserItemId),
  /** Default: after `openerItemId`, else first for today tabs and last otherwise. */
  index: Schema.optional(NonNegativeInt),
  /** Show it in this window right away. */
  activateInWindowId: Schema.optional(BrowserWindowId),
  /** Ephemeral Ghost tab partition (`ghost-*`); never persisted onto normal profiles. */
  ghostPartition: Schema.optional(Schema.String),
}).check(
  Schema.makeFilter(
    (input) =>
      input.kind === "favorite" ||
      input.spaceId !== undefined ||
      "Only favorites are created without a space.",
  ),
);
export type CreateItemInput = typeof CreateItemInput.Type;

export const UpdateItemInput = Schema.Struct({
  itemId: BrowserItemId,
  customTitle: Schema.optional(Schema.NullOr(BrowserTitle)),
  pinnedUrl: Schema.optional(Schema.NullOr(BrowserUrl)),
  /** Folders only: change a live folder's provider or query in place. */
  liveFolder: Schema.optional(Schema.NullOr(BrowserLiveFolder)),
  keepAwake: Schema.optional(Schema.Boolean),
  collapsed: Schema.optional(Schema.Boolean),
});
export type UpdateItemInput = typeof UpdateItemInput.Type;

/** Reorders, reparents, changes space, or changes kind (today to pinned and back, to favorite). */
export const MoveItemInput = Schema.Struct({
  itemId: BrowserItemId,
  kind: Schema.optional(BrowserItemKind),
  spaceId: Schema.optional(Schema.NullOr(SpaceId)),
  /** Becoming a favorite: whose grid. Default: the profile of the item's space. */
  profileId: Schema.optional(BrowserProfileId),
  parentId: Schema.optional(Schema.NullOr(BrowserItemId)),
  index: NonNegativeInt,
});
export type MoveItemInput = typeof MoveItemInput.Type;

export const BrowserItemIdsInput = Schema.Struct({
  itemIds: Schema.Array(BrowserItemId).check(Schema.isMinLength(1), Schema.isMaxLength(1_000)),
});
export type BrowserItemIdsInput = typeof BrowserItemIdsInput.Type;

export const BrowserItemInput = Schema.Struct({ itemId: BrowserItemId });
export type BrowserItemInput = typeof BrowserItemInput.Type;

export const CreateSplitInput = Schema.Struct({
  /** Default: the store mints one. Pass the record's own id when restoring a synced split. */
  id: Schema.optional(SplitId),
  spaceId: SpaceId,
  paneItemIds: Schema.Array(BrowserItemId).check(
    Schema.isMinLength(BROWSER_SPLIT_MIN_PANES),
    Schema.isMaxLength(BROWSER_SPLIT_MAX_PANES),
  ),
  layout: Schema.optional(SplitLayout),
});
export type CreateSplitInput = typeof CreateSplitInput.Type;

export const UpdateSplitInput = Schema.Struct({
  splitId: SplitId,
  layout: Schema.optional(SplitLayout),
  paneItemIds: Schema.optional(Schema.Array(BrowserItemId)),
  ratios: Schema.optional(Schema.Array(SplitFraction)),
});
export type UpdateSplitInput = typeof UpdateSplitInput.Type;

export const SplitInput = Schema.Struct({ splitId: SplitId });
export type SplitInput = typeof SplitInput.Type;

export const SearchArchivedItemsInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(512)),
  spaceId: Schema.optional(SpaceId),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: BROWSER_HISTORY_SEARCH_MAX_RESULTS })),
  ),
});
export type SearchArchivedItemsInput = typeof SearchArchivedItemsInput.Type;

export const SearchSuggestionsInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(200)),
});
export type SearchSuggestionsInput = typeof SearchSuggestionsInput.Type;

export const ActivateItemInput = Schema.Struct({
  windowId: BrowserWindowId,
  itemId: BrowserItemId,
});
export type ActivateItemInput = typeof ActivateItemInput.Type;

/** The live guest for an item, woken (back stack restored) if it slept. */
export const WakeItemResult = Schema.Struct({ itemId: BrowserItemId, tabId: PreviewTabId });
export type WakeItemResult = typeof WakeItemResult.Type;

export const ActivateSpaceInput = Schema.Struct({ windowId: BrowserWindowId, spaceId: SpaceId });
export type ActivateSpaceInput = typeof ActivateSpaceInput.Type;

export const OpenBrowserWindowInput = Schema.Struct({
  spaceId: Schema.optional(SpaceId),
  itemId: Schema.optional(BrowserItemId),
});
export type OpenBrowserWindowInput = typeof OpenBrowserWindowInput.Type;

export const OpenLittleWindowInput = Schema.Struct({
  url: Schema.optional(BrowserUrl),
  /** Profile for the guest. Default: the built-in `default` profile. */
  profileId: Schema.optional(BrowserProfileId),
});
export type OpenLittleWindowInput = typeof OpenLittleWindowInput.Type;

export const BrowserWindowInput = Schema.Struct({ windowId: BrowserWindowId });

/** `mica` asks for the Windows 11 system backdrop behind the frame; `solid` is the opaque frame. */
export const BrowserWindowMaterial = Schema.Literals(["solid", "mica"]);
export type BrowserWindowMaterial = typeof BrowserWindowMaterial.Type;

/**
 * What a shell renderer tells main about its title bar: the frame paper and ink it is drawing
 * (hex, resolved from the space and theme tokens) so the native caption buttons match.
 */
export const WindowChromeInput = Schema.Struct({
  windowId: BrowserWindowId,
  frameColor: SpaceColor,
  symbolColor: SpaceColor,
  dark: Schema.Boolean,
});
export type WindowChromeInput = typeof WindowChromeInput.Type;

/**
 * `material` is what main actually applied (the renderer only paints translucent when it is
 * `mica`); `captionOverlay` is true when native caption buttons are drawn over the page.
 */
export const WindowChromeState = Schema.Struct({
  material: BrowserWindowMaterial,
  captionOverlay: Schema.Boolean,
});
export type WindowChromeState = typeof WindowChromeState.Type;
export type BrowserWindowInput = typeof BrowserWindowInput.Type;

export const UpdateWindowInput = Schema.Struct({
  windowId: BrowserWindowId,
  sidebarWidth: Schema.optional(BrowserWindowState.fields.sidebarWidth),
  sidebarCollapsed: Schema.optional(Schema.Boolean),
  panelOpen: Schema.optional(Schema.Boolean),
  panelWidth: Schema.optional(BrowserWindowState.fields.panelWidth),
  panelThread: Schema.optional(Schema.NullOr(BrowserThreadRef)),
});
export type UpdateWindowInput = typeof UpdateWindowInput.Type;

/** Little Arc "Open in space": recreates the guest there with its back stack. */
export const MoveLittleToSpaceInput = Schema.Struct({
  littleWindowId: BrowserWindowId,
  spaceId: SpaceId,
  targetWindowId: Schema.optional(BrowserWindowId),
});
export type MoveLittleToSpaceInput = typeof MoveLittleToSpaceInput.Type;

/** Dragging a tab into another browser window: same item, new guest, back stack restored. */
export const MoveItemToWindowInput = Schema.Struct({
  itemId: BrowserItemId,
  targetWindowId: BrowserWindowId,
});
export type MoveItemToWindowInput = typeof MoveItemToWindowInput.Type;

export const BrowserOpenDisposition = Schema.Literals(["today", "peek", "little", "background"]);
export type BrowserOpenDisposition = typeof BrowserOpenDisposition.Type;

/**
 * Main asks a window to open a URL it cannot place itself: a target=_blank link, a link out of a
 * pinned tab (Peek), or a URL from another app (Little).
 */
export const BrowserOpenRequest = Schema.Struct({
  windowId: BrowserWindowId,
  url: BrowserUrl,
  disposition: BrowserOpenDisposition,
  sourceItemId: Schema.NullOr(BrowserItemId),
  profileId: BrowserProfileId,
});
export type BrowserOpenRequest = typeof BrowserOpenRequest.Type;

/** Keys main sees first (a focused guest swallows them) and forwards to the window's shell. */
export const BrowserShellCommand = Schema.Literals([
  "new-tab",
  "open-location",
  "command-bar",
  "close-tab",
  "reopen-closed-tab",
  "toggle-sidebar",
  "toggle-agent-panel",
  "next-tab",
  "previous-tab",
  "next-space",
  "previous-space",
  "copy-url",
  "peek-close",
  "stop-all-agents",
  "select-space-1",
  "select-space-2",
  "select-space-3",
  "select-space-4",
  "select-space-5",
  "select-space-6",
  "select-space-7",
  "select-space-8",
  "select-space-9",
]);
export type BrowserShellCommand = typeof BrowserShellCommand.Type;

export const BrowserShellCommandEvent = Schema.Struct({
  windowId: BrowserWindowId,
  command: BrowserShellCommand,
});
export type BrowserShellCommandEvent = typeof BrowserShellCommandEvent.Type;

export const BrowserHistoryTransition = Schema.Literals([
  "link",
  "typed",
  "reload",
  "back-forward",
  "redirect",
  "other",
]);
export type BrowserHistoryTransition = typeof BrowserHistoryTransition.Type;

export const SearchHistoryInput = Schema.Struct({
  /** FTS5 match on URL and title; empty returns the most recent. */
  query: Schema.String.check(Schema.isMaxLength(512)),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: BROWSER_HISTORY_SEARCH_MAX_RESULTS })),
  ),
});
export type SearchHistoryInput = typeof SearchHistoryInput.Type;

export const BrowserHistoryMatch = Schema.Struct({
  url: BrowserUrl,
  title: BrowserTitle,
  lastVisitedAt: IsoDateTime,
  visitCount: PositiveInt,
  typedCount: NonNegativeInt,
});
export type BrowserHistoryMatch = typeof BrowserHistoryMatch.Type;

export const SearchHistoryResult = Schema.Struct({
  matches: Schema.Array(BrowserHistoryMatch),
});
export type SearchHistoryResult = typeof SearchHistoryResult.Type;

export const ClearHistoryInput = Schema.Struct({
  /** Clear visits at or after this time; omitted clears everything. */
  since: Schema.optional(IsoDateTime),
  /** Clear one URL's visits only. */
  url: Schema.optional(BrowserUrl),
});
export type ClearHistoryInput = typeof ClearHistoryInput.Type;

export const LendApprovalPolicy = Schema.Literals([
  "prompt-once-per-thread",
  "always-prompt",
  "auto",
]);
export type LendApprovalPolicy = typeof LendApprovalPolicy.Type;

export const BrowserSettings = Schema.Struct({
  /** 0 never sleeps tabs. */
  sleepAfterMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 7 * DAY_MS })),
  maxLiveTabsPerWindow: Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: 200 })),
  defaultSearchEngine: SearchEngine,
  /** Sends what you type in the command bar to the search engine for live suggestions. */
  searchSuggestions: Schema.Boolean,
  defaultArchiveAfterMs: ArchiveAfterMs,
  restoreWindowsOnLaunch: Schema.Boolean,
  /** Windows 11 only: `mica` shows the system backdrop behind browser windows. */
  windowMaterial: BrowserWindowMaterial,
  /** Links out of pinned and favorite tabs open in Peek. */
  peekExternalLinksFromPinned: Schema.Boolean,
  /** Lends of the user's tabs to local threads. Panel-triggered lends never prompt. */
  localLendApproval: LendApprovalPolicy,
  /** Lends to outside MCP clients. */
  outsideLendApproval: Schema.Literals(["prompt-once-per-client", "always-prompt"]),
  offerToSavePasswords: Schema.Boolean,
});
export type BrowserSettings = typeof BrowserSettings.Type;

export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  sleepAfterMs: DEFAULT_BROWSER_SLEEP_AFTER_MS,
  maxLiveTabsPerWindow: DEFAULT_BROWSER_MAX_LIVE_TABS_PER_WINDOW,
  defaultSearchEngine: DEFAULT_SEARCH_ENGINE,
  searchSuggestions: true,
  defaultArchiveAfterMs: DEFAULT_BROWSER_ARCHIVE_AFTER_MS,
  restoreWindowsOnLaunch: true,
  windowMaterial: "solid",
  peekExternalLinksFromPinned: true,
  localLendApproval: "auto",
  outsideLendApproval: "prompt-once-per-client",
  offerToSavePasswords: true,
};

/** Settings > Browser > Agent context. No secrets: Keystone authenticates with its own OAuth. */
export const AgentContextSettings = Schema.Struct({
  /** Obsidian vault folder on this machine; its AGENTS.md is included in the Browser project. */
  vaultPath: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(4_096))),
  keystoneMcpUrl: Schema.NullOr(BrowserUrl),
  defaultPanelProvider: Schema.NullOr(ProviderInstanceId),
  defaultPanelModel: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
});
export type AgentContextSettings = typeof AgentContextSettings.Type;

/** @public */
export const DEFAULT_AGENT_CONTEXT_SETTINGS: AgentContextSettings = {
  vaultPath: null,
  keystoneMcpUrl: null,
  defaultPanelProvider: null,
  defaultPanelModel: null,
};

/** Result of writing the Browser project's AGENTS.md, CLAUDE.md and `.mcp.json`. */
export const AgentProjectBootstrapResult = Schema.Struct({
  projectRoot: TrimmedNonEmptyString,
  writtenFiles: Schema.Array(TrimmedNonEmptyString),
});
export type AgentProjectBootstrapResult = typeof AgentProjectBootstrapResult.Type;

export const ArcImportCounts = Schema.Struct({
  profiles: NonNegativeInt,
  spaces: NonNegativeInt,
  favorites: NonNegativeInt,
  pinned: NonNegativeInt,
  folders: NonNegativeInt,
  todayTabs: NonNegativeInt,
  passwords: NonNegativeInt,
  cookies: NonNegativeInt,
  archived: NonNegativeInt,
  history: NonNegativeInt,
});
export type ArcImportCounts = typeof ArcImportCounts.Type;

export const ArcInstallDetection = Schema.Struct({
  found: Schema.Boolean,
  /** Arc's data folder. Never a file's contents. */
  dataPath: Schema.NullOr(TrimmedNonEmptyString),
  /** What a dry run would import; null when Arc was not found or the sidebar could not be read. */
  counts: Schema.NullOr(ArcImportCounts),
  /** Passwords use app-bound encryption this process cannot read; offer the CSV fallback. */
  passwordsNeedCsv: Schema.Boolean,
});
export type ArcInstallDetection = typeof ArcInstallDetection.Type;

export const ArcImportOptions = Schema.Struct({
  includeTodayTabs: Schema.Boolean,
  includeCookies: Schema.Boolean,
  includePasswords: Schema.Boolean,
  /** Arc's exported passwords CSV, used instead of decrypting `Login Data`. */
  passwordsCsvPath: Schema.optional(TrimmedNonEmptyString),
  /** Import into an empty store only; refuse when spaces already exist. */
  requireEmptyStore: Schema.optional(Schema.Boolean),
});
export type ArcImportOptions = typeof ArcImportOptions.Type;

export const ArcImportStage = Schema.Literals([
  "reading-sidebar",
  "creating-profiles",
  "creating-spaces",
  "creating-items",
  "importing-cookies",
  "importing-passwords",
  "done",
]);
export type ArcImportStage = typeof ArcImportStage.Type;

export const ArcImportProgress = Schema.Struct({
  stage: ArcImportStage,
  completed: NonNegativeInt,
  total: NonNegativeInt,
});
export type ArcImportProgress = typeof ArcImportProgress.Type;

export const ArcImportWarning = Schema.Struct({
  code: Schema.Literals([
    "profile-limit",
    "unsupported-item",
    "password-decrypt-failed",
    "cookie-import-failed",
    "duplicate-skipped",
  ]),
  count: PositiveInt,
});
export type ArcImportWarning = typeof ArcImportWarning.Type;

export const ArcImportResult = Schema.Struct({
  /** Must equal the counts Arc's own UI shows. */
  imported: ArcImportCounts,
  warnings: Schema.Array(ArcImportWarning),
});
export type ArcImportResult = typeof ArcImportResult.Type;

/** What the renderer may see of a saved login. The secret never leaves main except to fill. */
export const SavedCredential = Schema.Struct({
  id: CredentialId,
  origin: BrowserOrigin,
  username: Schema.String.check(Schema.isMaxLength(512)),
  source: Schema.Literals(["arc-import", "saved", "csv-import"]),
  createdAt: IsoDateTime,
  lastUsedAt: Schema.NullOr(IsoDateTime),
});
export type SavedCredential = typeof SavedCredential.Type;

export const ListCredentialsInput = Schema.Struct({
  origin: Schema.optional(BrowserOrigin),
});
export type ListCredentialsInput = typeof ListCredentialsInput.Type;

export const CredentialInput = Schema.Struct({ credentialId: CredentialId });
export type CredentialInput = typeof CredentialInput.Type;

export const CredentialSavePrompt = Schema.Struct({
  promptId: AgentRequestId,
  windowId: BrowserWindowId,
  itemId: Schema.NullOr(BrowserItemId),
  origin: BrowserOrigin,
  username: Schema.String.check(Schema.isMaxLength(512)),
  /** True when a saved login for this origin and username would be replaced. */
  updatesExisting: Schema.Boolean,
});
export type CredentialSavePrompt = typeof CredentialSavePrompt.Type;

export const RespondToCredentialSavePromptInput = Schema.Struct({
  promptId: AgentRequestId,
  response: Schema.Literals(["save", "never-for-site", "dismiss"]),
});
export type RespondToCredentialSavePromptInput = typeof RespondToCredentialSavePromptInput.Type;

export const AutofillQuery = Schema.Struct({ origin: BrowserOrigin });
export type AutofillQuery = typeof AutofillQuery.Type;

export const AutofillSuggestions = Schema.Struct({
  suggestions: Schema.Array(Schema.Struct({ credentialId: CredentialId, username: Schema.String })),
});
export type AutofillSuggestions = typeof AutofillSuggestions.Type;

export const AutofillFillRequest = Schema.Struct({
  origin: BrowserOrigin,
  credentialId: CredentialId,
});
export type AutofillFillRequest = typeof AutofillFillRequest.Type;

export const AutofillFill = Schema.Struct({ username: Schema.String, password: Schema.String });
export type AutofillFill = typeof AutofillFill.Type;

export const AutofillSubmitted = Schema.Struct({
  origin: BrowserOrigin,
  username: Schema.String.check(Schema.isMaxLength(512)),
  password: Schema.String.check(Schema.isMaxLength(4_096)),
});
export type AutofillSubmitted = typeof AutofillSubmitted.Type;

export const TabLeaseMode = Schema.Literals(["read", "act"]);
export type TabLeaseMode = typeof TabLeaseMode.Type;

/** An MCP client approved through T3's outside-agent OAuth. */
export const OutsideClientId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type OutsideClientId = typeof OutsideClientId.Type;

export const AgentPrincipal = Schema.Union([
  /** A thread on this (the browser) environment. */
  Schema.TaggedStruct("Thread", {
    environmentId: EnvironmentId,
    threadId: ThreadId,
    providerInstanceId: Schema.NullOr(ProviderInstanceId),
  }),
  /** An outside MCP client; its calls run on `mirrorThreadId`. */
  Schema.TaggedStruct("OutsideClient", {
    clientId: OutsideClientId,
    clientName: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    machine: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    mirrorThreadId: ThreadId,
  }),
]);
export type AgentPrincipal = typeof AgentPrincipal.Type;

/** What the tab row, page chip and Agents pill show: "Claude on Lewis". */
export const AgentPrincipalDisplay = Schema.Struct({
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  /** Provider driver kind for the icon, such as `claudeAgent` or `codex`; null when unknown. */
  providerKind: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  /** One letter for the environment badge, such as "L" for Lewis. */
  environmentInitial: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(2))),
});
export type AgentPrincipalDisplay = typeof AgentPrincipalDisplay.Type;

export const AgentLeaseState = Schema.Literals([
  /** The agent may act (act mode) or read (read mode). */
  "active",
  /** The user took over; the lease stays and the agent may resume after hand-back. */
  "human-control",
]);
export type AgentLeaseState = typeof AgentLeaseState.Type;

/** A user tab lent to a thread. Stop removes the lease; there is no stopped lease. */
export const AgentLease = Schema.Struct({
  leaseId: AgentLeaseId,
  itemId: BrowserItemId,
  /** The desktop preview tab id the agent passes to `preview_*` or `browser_*` tools. */
  tabId: PreviewTabId,
  mode: TabLeaseMode,
  state: AgentLeaseState,
  principal: AgentPrincipal,
  display: AgentPrincipalDisplay,
  grantedAt: IsoDateTime,
  lastAgentInputAt: Schema.NullOr(IsoDateTime),
  /** Agent input within the last AGENT_DRIVING_WINDOW_MS. Drives the pulsing ring. */
  driving: Schema.Boolean,
  /**
   * The page was open before Wheelhouse could guard it, so the agent's clicks are held back until
   * the user reloads it ("Let the agent use this tab").
   */
  needsReload: Schema.optionalKey(Schema.Boolean),
});
export type AgentLease = typeof AgentLease.Type;

/** A background tab an agent opened itself (not a lent user tab), for the Agents pill. */
export const AgentBackgroundTab = Schema.Struct({
  tabId: PreviewTabId,
  threadId: ThreadId,
  spaceId: Schema.NullOr(SpaceId),
  profileId: BrowserProfileId,
  title: BrowserTitle,
  origin: Schema.NullOr(BrowserOrigin),
  display: AgentPrincipalDisplay,
  driving: Schema.Boolean,
});
export type AgentBackgroundTab = typeof AgentBackgroundTab.Type;

/** Why Stop could not prove an agent's work on a tab ended. */
export const AgentStopUnsettledReason = Schema.Literals([
  "running-action",
  "lend-in-progress",
  "host-unresponsive",
]);
export type AgentStopUnsettledReason = typeof AgentStopUnsettledReason.Type;

/** Work Stop asked to end that the host has not proven ended. It stays listed, with no timeout, until the host proves it or the tab closes. */
export const AgentStoppingTab = Schema.Struct({
  threadId: ThreadId,
  tabId: Schema.NullOr(PreviewTabId),
  display: AgentPrincipalDisplay,
  reason: AgentStopUnsettledReason,
  since: IsoDateTime,
});
export type AgentStoppingTab = typeof AgentStoppingTab.Type;

/** A Stop's result: complete only when every action it stopped is proven to have ended. */
export const AgentStopOutcome = Schema.Struct({
  complete: Schema.Boolean,
  unsettled: Schema.Array(AgentStoppingTab),
  /** False when the Stop is in force but neither the database nor the fallback could record it yet. */
  saved: Schema.optionalKey(Schema.Boolean),
});
export type AgentStopOutcome = typeof AgentStopOutcome.Type;

export const AgentAuditHealth = Schema.Struct({
  healthy: Schema.Boolean,
  failedAt: Schema.NullOr(IsoDateTime),
  /** Actions a previous run dispatched without recording how they ended; they may have taken effect. */
  unknownOutcomes: Schema.optionalKey(NonNegativeInt),
  /** Stops or revokes in force now that no disk holds yet; the server keeps retrying to save them. */
  unsavedStops: Schema.optionalKey(NonNegativeInt),
  /** Fallback records that failed their checksum and were set aside instead of merged. */
  corruptFallbackRecords: Schema.optionalKey(NonNegativeInt),
});
export type AgentAuditHealth = typeof AgentAuditHealth.Type;

export const AgentActivitySnapshot = Schema.Struct({
  leases: Schema.Array(AgentLease),
  backgroundTabs: Schema.Array(AgentBackgroundTab),
  stopping: Schema.optionalKey(Schema.Array(AgentStoppingTab)),
  audit: Schema.optionalKey(AgentAuditHealth),
});
export type AgentActivitySnapshot = typeof AgentActivitySnapshot.Type;

/** A thread or client asking for one of the user's tabs, awaiting the user's answer. */
export const AgentLendRequest = Schema.Struct({
  requestId: AgentRequestId,
  itemId: BrowserItemId,
  mode: TabLeaseMode,
  principal: AgentPrincipal,
  display: AgentPrincipalDisplay,
  /** The agent's stated reason, at most one line. */
  reason: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
  /** Set when another thread holds the tab and confirming moves the lease. */
  replacesLeaseId: Schema.NullOr(AgentLeaseId),
  requestedAt: IsoDateTime,
});
export type AgentLendRequest = typeof AgentLendRequest.Type;

export const RespondToLendRequestInput = Schema.Struct({
  requestId: AgentRequestId,
  approve: Schema.Boolean,
  /** Approve this principal's later requests without asking (per the lend policy). */
  remember: Schema.optional(Schema.Boolean),
});
export type RespondToLendRequestInput = typeof RespondToLendRequestInput.Type;

export const LendTabInput = Schema.Struct({
  itemId: BrowserItemId,
  thread: BrowserThreadRef,
  mode: TabLeaseMode,
  /** The user lent it from the agent panel; never prompts. */
  fromPanel: Schema.Boolean,
});
export type LendTabInput = typeof LendTabInput.Type;

export const AgentLeaseInput = Schema.Struct({ leaseId: AgentLeaseId });
export type AgentLeaseInput = typeof AgentLeaseInput.Type;

/** Binds or unbinds a desktop guest to a server preview session (`PreviewManager.setServerTab`). */
export const SetServerTabInput = Schema.Struct({
  tabId: PreviewTabId,
  serverTab: Schema.NullOr(Schema.Struct({ threadId: ThreadId, tabId: PreviewTabId })),
});
export type SetServerTabInput = typeof SetServerTabInput.Type;

/** A Browse-style handoff: the agent needs the user to do something on the page. */
export const AgentHandoff = Schema.Struct({
  handoffId: AgentRequestId,
  itemId: Schema.NullOr(BrowserItemId),
  tabId: PreviewTabId,
  display: AgentPrincipalDisplay,
  message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(280)),
  requestedAt: IsoDateTime,
});
export type AgentHandoff = typeof AgentHandoff.Type;

export const AgentHandoffOutcome = Schema.Literals(["done", "cancelled", "timeout"]);
export type AgentHandoffOutcome = typeof AgentHandoffOutcome.Type;

export const ResolveHandoffInput = Schema.Struct({
  handoffId: AgentRequestId,
  outcome: Schema.Literals(["done", "cancelled"]),
});
export type ResolveHandoffInput = typeof ResolveHandoffInput.Type;

export const AgentGrantState = Schema.Literals(["active", "stopped", "revoked"]);
export type AgentGrantState = typeof AgentGrantState.Type;

/** `unexpected-restart`: the server last exited without recording an orderly exit, so access waits for the user. */
export const AgentGrantPausedReason = Schema.Literals(["unexpected-restart"]);
export type AgentGrantPausedReason = typeof AgentGrantPausedReason.Type;

/**
 * An outside client's standing access. `stopped` fails every call with `stopped_by_user`.
 * `awaitingApproval` marks a sign-in the user never allowed: it is set when the sign-in is
 * recorded without an approval and cleared on the first allow or a revoke.
 */
export const AgentGrant = Schema.Struct({
  clientId: OutsideClientId,
  clientName: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  machine: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  mirrorThreadId: Schema.NullOr(ThreadId),
  state: AgentGrantState,
  awaitingApproval: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  pausedReason: Schema.optionalKey(AgentGrantPausedReason),
  approvedAt: IsoDateTime,
  lastUsedAt: Schema.NullOr(IsoDateTime),
});
export type AgentGrant = typeof AgentGrant.Type;

export const ListAgentGrantsResult = Schema.Struct({ grants: Schema.Array(AgentGrant) });
export type ListAgentGrantsResult = typeof ListAgentGrantsResult.Type;

export const AgentGrantInput = Schema.Struct({ clientId: OutsideClientId });
export type AgentGrantInput = typeof AgentGrantInput.Type;

export const StopAgentInput = Schema.Struct({ threadId: ThreadId });
export type StopAgentInput = typeof StopAgentInput.Type;

/** Prompts raised before a window opened, so a late window can still answer them. */
export const PendingAgentRequests = Schema.Struct({
  lendRequests: Schema.Array(AgentLendRequest),
  handoffs: Schema.Array(AgentHandoff),
});
export type PendingAgentRequests = typeof PendingAgentRequests.Type;

/** @public */
export const BROWSER_TOOL_NAMES = [
  "browser_tabs",
  "browser_request_tab",
  "browser_return_tab",
  "browser_open",
  "browser_status",
  "browser_snapshot",
  "browser_act",
  "browser_evaluate",
  "browser_wait_for",
  "browser_navigate",
  "browser_dialog",
  "browser_close",
  "browser_recording_start",
  "browser_recording_stop",
  "browser_handoff",
] as const;
export type BrowserToolName = (typeof BROWSER_TOOL_NAMES)[number];

export const AgentAuditOperation = Schema.Literals([
  "grant",
  "revoke",
  "lend-request",
  "lend",
  "return",
  "take-over",
  "hand-back",
  "stop",
  "stop-all",
  "handoff",
  "tool-call",
  "audit-recovery",
]);
export type AgentAuditOperation = typeof AgentAuditOperation.Type;

/**
 * `pending` is a write-ahead intent recorded before a browser operation dispatches; it becomes
 * `ok`, `failed` or `stopped` when the outcome is known, or `unknown` when the server restarted
 * first (the operation may have taken effect).
 */
export const AgentAuditResult = Schema.Literals([
  "ok",
  "denied",
  "failed",
  "stopped",
  "pending",
  "unknown",
]);
export type AgentAuditResult = typeof AgentAuditResult.Type;

/** Whether a tool call can change a page (`act`) or only looks at it (`read`). */
export const AgentAuditActionClass = Schema.Literals(["read", "act"]);
export type AgentAuditActionClass = typeof AgentAuditActionClass.Type;

/** @public */
export const AUDIT_IDENTIFIER_MAX_LENGTH = 128;
/** @public */
export const AUDIT_IDENTIFIER_PATTERN = /^[A-Za-z0-9._:@+-]+$/;
/** @public */
export const AUDIT_ORIGIN_PATTERN =
  /^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?$|^https?:\/\/\[[0-9A-Fa-f:.]+\](?::[0-9]{1,5})?$/;
/** @public */
export const AUDIT_ORIGIN_MAX_LENGTH = 300;

const auditIdentifier = <S extends Schema.Top & { readonly Type: string }>(schema: S) =>
  schema.check(
    Schema.isMaxLength(AUDIT_IDENTIFIER_MAX_LENGTH),
    Schema.isPattern(AUDIT_IDENTIFIER_PATTERN),
  );

/**
 * One audit row. Operation names and outcomes only: never typed text, page content, cookies,
 * or URLs with a path or query (`origin` at most). Every client-derived field is bounded and
 * limited to a fixed character set.
 */
export const AgentAuditEntry = Schema.Struct({
  id: NonNegativeInt,
  at: IsoDateTime,
  operation: AgentAuditOperation,
  /** The MCP tool name for `tool-call` rows, such as `browser_act`. */
  toolName: Schema.NullOr(Schema.Literals(BROWSER_TOOL_NAMES)),
  result: AgentAuditResult,
  /** An enumerated failure code, or `upstream_failure` for an unrecognized upstream error. */
  reason: Schema.NullOr(
    TrimmedNonEmptyString.check(Schema.isMaxLength(64), Schema.isPattern(/^[a-z0-9_:-]+$/)),
  ),
  principalLabel: TrimmedNonEmptyString.check(
    Schema.isMaxLength(64),
    Schema.isPattern(/^[A-Za-z0-9 _().:@/+ -]+$/),
  ),
  /** Refusals and agent requests with the same principal, reason and tool are coalesced into one row. */
  count: Schema.optionalKey(PositiveInt),
  /** The first occurrence in an aggregate; `at` is the most recent one. */
  firstAt: Schema.optionalKey(IsoDateTime),
  environmentId: Schema.NullOr(auditIdentifier(EnvironmentId)),
  threadId: Schema.NullOr(auditIdentifier(ThreadId)),
  clientId: Schema.NullOr(auditIdentifier(OutsideClientId)),
  itemId: Schema.NullOr(BrowserItemId),
  origin: Schema.NullOr(
    BrowserOrigin.check(
      Schema.isMaxLength(AUDIT_ORIGIN_MAX_LENGTH),
      Schema.isPattern(AUDIT_ORIGIN_PATTERN),
    ),
  ),
  /** The preview tab a tool call targeted. */
  tabId: Schema.optionalKey(auditIdentifier(PreviewTabId)),
  actionClass: Schema.optionalKey(AgentAuditActionClass),
});
export type AgentAuditEntry = typeof AgentAuditEntry.Type;

export const ListAuditInput = Schema.Struct({
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: BROWSER_AUDIT_MAX_ROWS })),
  ),
  /** Rows with `id` below this, for paging back. */
  beforeId: Schema.optional(NonNegativeInt),
});
export type ListAuditInput = typeof ListAuditInput.Type;

export const ListAuditResult = Schema.Struct({ entries: Schema.Array(AgentAuditEntry) });
export type ListAuditResult = typeof ListAuditResult.Type;

/** Error codes `browser_*` tools return in `OrchestratorMcpFailure.code`-style failures. */
export const BrowserToolErrorCode = Schema.Literals([
  "stopped_by_user",
  "audit_unavailable",
  "lend_denied",
  "lend_timeout",
  "no_grant",
  "item_not_found",
  "space_not_found",
  "tab_asleep",
  "not_lent_to_caller",
  "browser_unavailable",
]);
export type BrowserToolErrorCode = typeof BrowserToolErrorCode.Type;

export const BrowserTabsInput = Schema.Struct({
  spaceId: Schema.optional(SpaceId),
  includeArchived: Schema.optional(Schema.Boolean),
});
export type BrowserTabsInput = typeof BrowserTabsInput.Type;

/** `browser_tabs`: full URLs and tab ids only for items lent to the caller. */
export const BrowserTabsResult = Schema.Struct({
  spaces: Schema.Array(
    Schema.Struct({
      id: SpaceId,
      name: SpaceName,
      profileId: BrowserProfileId,
      shownInWindow: Schema.Boolean,
    }),
  ),
  profiles: Schema.Array(BrowserProfile),
  items: Schema.Array(
    Schema.Struct({
      itemId: BrowserItemId,
      spaceId: Schema.NullOr(SpaceId),
      kind: BrowserItemKind,
      title: BrowserTitle,
      origin: Schema.NullOr(BrowserOrigin),
      awake: Schema.Boolean,
      shown: Schema.Boolean,
      archived: Schema.Boolean,
      leasedBy: Schema.NullOr(AgentPrincipalDisplay),
      leasedToCaller: Schema.Boolean,
      /** Present only when `leasedToCaller`. */
      tabId: Schema.optional(PreviewTabId),
      url: Schema.optional(BrowserUrl),
    }),
  ),
  /** The tab in the focused browser window. */
  current: Schema.NullOr(Schema.Struct({ windowId: BrowserWindowId, itemId: BrowserItemId })),
});
export type BrowserTabsResult = typeof BrowserTabsResult.Type;

export const BrowserRequestTabInput = Schema.Struct({
  item: Schema.Union([Schema.Literal("current"), BrowserItemId]).annotate({
    description: "An itemId from browser_tabs, or 'current' for the tab the user is looking at.",
  }),
  mode: TabLeaseMode.annotate({
    description: "'read' to snapshot and inspect; 'act' to click, type and navigate.",
  }),
  reason: Schema.optional(
    Schema.String.check(Schema.isMaxLength(200)).annotate({
      description: "One line the user sees in the approval prompt.",
    }),
  ),
});
export type BrowserRequestTabInput = typeof BrowserRequestTabInput.Type;

export const BrowserRequestTabResult = Schema.Struct({
  leaseId: AgentLeaseId,
  itemId: BrowserItemId,
  tabId: PreviewTabId,
  mode: TabLeaseMode,
});
export type BrowserRequestTabResult = typeof BrowserRequestTabResult.Type;

export const BrowserReturnTabInput = Schema.Struct({
  tabId: PreviewTabId,
});
export type BrowserReturnTabInput = typeof BrowserReturnTabInput.Type;

export const BrowserReturnTabResult = Schema.Struct({ returned: Schema.Boolean });
export type BrowserReturnTabResult = typeof BrowserReturnTabResult.Type;

/** `browser_open` (outside clients): a background tab in a space's profile, owned by the caller. */
export const BrowserOpenInput = Schema.Struct({
  url: PreviewAutomationOpenInput.fields.url,
  space: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(64)).annotate({
      description: "Space id or name from browser_tabs; its profile is used. Default: the user's.",
    }),
  ),
});
export type BrowserOpenInput = typeof BrowserOpenInput.Type;

export const BrowserHandoffInput = Schema.Struct({
  ...PreviewAutomationTabTargetInput.fields,
  message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(280)).annotate({
    description: "What the user should do, such as 'Sign in to GitHub'.",
  }),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 30 * MINUTE_MS })),
  ).annotate({ description: "Default 600000." }),
});
export type BrowserHandoffInput = typeof BrowserHandoffInput.Type;

export const BrowserHandoffResult = Schema.Struct({ outcome: AgentHandoffOutcome });
export type BrowserHandoffResult = typeof BrowserHandoffResult.Type;

/** The snapshot tool's own fields (`preview_snapshot` defines them on the server). */
export const BrowserSnapshotInput = Schema.Struct({
  ...PreviewAutomationTabTargetInput.fields,
  includeImage: Schema.optional(
    Schema.Boolean.annotate({ description: "Default false. True only to see the page." }),
  ),
});
export type BrowserSnapshotInput = typeof BrowserSnapshotInput.Type;

export const BrowserEvaluateResult = Schema.Struct({ value: Schema.Unknown });
export type BrowserEvaluateResult = typeof BrowserEvaluateResult.Type;

/**
 * Inputs and results of the mirror tools, identical to their `preview_*` twins so upstream fixes
 * to snapshot and act carry over.
 */
export const BrowserStatusInput = PreviewAutomationTabTargetInput;
export const BrowserStatusResult = PreviewAutomationStatus;
export const BrowserSnapshotResult = Schema.Union([
  PreviewAutomationSnapshot,
  PreviewAutomationSnapshotMetadata,
]);
export const BrowserActInput = PreviewAutomationActInput;
/** What a typed field holds after `type`, so a retry can see what landed; null for secret fields. */
const BrowserTypeResult = Schema.Struct({ value: Schema.NullOr(Schema.String) });
export const BrowserActResult = Schema.Union([
  PreviewAutomationSelectResult,
  BrowserTypeResult,
  Schema.Struct({}),
]);
export const BrowserEvaluateInput = PreviewAutomationEvaluateInput;
export const BrowserWaitForInput = PreviewAutomationWaitForInput;
export const BrowserNavigateInput = PreviewAutomationNavigateInput;
export const BrowserDialogInput = PreviewAutomationDialogInput;
export const BrowserCloseInput = PreviewAutomationTabTargetInput;
export const BrowserRecordingStartInput = PreviewAutomationTabTargetInput;
export const BrowserRecordingStartResult = PreviewAutomationRecordingStatus;
export const BrowserRecordingStopInput = PreviewAutomationTabTargetInput;
export const BrowserRecordingStopResult = PreviewAutomationRecordingArtifact;

/**
 * Tools threads on the browser environment also see; the rest are for outside clients only.
 * @public
 */
export const BROWSER_THREAD_TOOL_NAMES = [
  "browser_tabs",
  "browser_request_tab",
  "browser_return_tab",
  "browser_handoff",
] as const satisfies ReadonlyArray<BrowserToolName>;

/**
 * Fork HTTP routes on the browser environment's server.
 * @public
 */
export const SLP_BROWSER_HTTP_PREFIX = "/api/slp-browser";

/**
 * The record kind the agent panel attaches when the user shares the current tab. It rides as a
 * forward-compatible unknown kind (`UnknownContextRecord` in composerContext.ts), so upstream's
 * closed kind list stays untouched and providers receive `payload` as JSON.
 * @public
 */
export const BROWSER_TAB_CONTEXT_KIND = "browser-tab";

export const BROWSER_TAB_CONTEXT_HINT =
  "The user shared this browser tab. Pass tabId to preview_snapshot or preview_status to read it; in act mode, preview_act and preview_navigate may drive it. Return it with browser_return_tab when done.";

export const BrowserTabContextPayload = Schema.Struct({
  version: Schema.Literal(1),
  /** The browser environment that owns the tab. */
  environmentId: EnvironmentId,
  tabId: PreviewTabId,
  itemId: BrowserItemId,
  spaceId: Schema.NullOr(SpaceId),
  title: BrowserTitle,
  url: Schema.NullOr(BrowserUrl),
  origin: Schema.NullOr(BrowserOrigin),
  mode: TabLeaseMode,
  hint: Schema.String.check(Schema.isMaxLength(500)),
});
export type BrowserTabContextPayload = typeof BrowserTabContextPayload.Type;

export const BrowserTabContextRecord = Schema.Struct({
  version: Schema.Literal(1),
  contextId: ComposerContextId,
  label: Schema.String.check(Schema.isMaxLength(COMPOSER_CONTEXT_LABEL_MAX_CHARS)),
  kind: Schema.Literal(BROWSER_TAB_CONTEXT_KIND),
  payload: BrowserTabContextPayload,
});
export type BrowserTabContextRecord = typeof BrowserTabContextRecord.Type;

export function makeBrowserTabContextRecord(input: {
  readonly contextId: ComposerContextId;
  readonly label: string;
  readonly payload: Omit<BrowserTabContextPayload, "version" | "hint">;
}): BrowserTabContextRecord {
  return {
    version: 1,
    contextId: input.contextId,
    label: input.label.slice(0, COMPOSER_CONTEXT_LABEL_MAX_CHARS),
    kind: BROWSER_TAB_CONTEXT_KIND,
    payload: { version: 1, ...input.payload, hint: BROWSER_TAB_CONTEXT_HINT },
  };
}

const isBrowserTabContextRecord = Schema.is(BrowserTabContextRecord);

/** Narrows any decoded composer context record (it arrives as an unknown kind) to a browser tab. */
export function asBrowserTabContextRecord(record: unknown): BrowserTabContextRecord | undefined {
  return isBrowserTabContextRecord(record) ? record : undefined;
}

interface InvokeSpec<I extends Schema.Top, O extends Schema.Top> {
  readonly channel: SlpBrowserChannel;
  readonly input: I;
  readonly output: O;
}

const invoke = <I extends Schema.Top, O extends Schema.Top>(
  channel: SlpBrowserChannel,
  input: I,
  output: O,
): InvokeSpec<I, O> => ({ channel, input, output });

/**
 * Every request the shell renderer makes of the desktop main process. Main registers one
 * `ipcMain.handle(channel)` per entry, decodes `input` and returns `output`. A method whose input
 * is `Schema.Void` takes no argument.
 */
export const SLP_BROWSER_INVOKE = {
  getSnapshot: invoke(SLP_BROWSER_INVOKE_CHANNELS.getSnapshot, Schema.Void, BrowserStoreSnapshot),

  createSpace: invoke(SLP_BROWSER_INVOKE_CHANNELS.createSpace, CreateSpaceInput, Space),
  updateSpace: invoke(SLP_BROWSER_INVOKE_CHANNELS.updateSpace, UpdateSpaceInput, Space),
  deleteSpace: invoke(SLP_BROWSER_INVOKE_CHANNELS.deleteSpace, DeleteSpaceInput, Schema.Void),
  moveSpace: invoke(SLP_BROWSER_INVOKE_CHANNELS.moveSpace, MoveSpaceInput, Schema.Void),
  separateSpaceProfile: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.separateSpaceProfile,
    SeparateSpaceProfileInput,
    Space,
  ),

  createItem: invoke(SLP_BROWSER_INVOKE_CHANNELS.createItem, CreateItemInput, BrowserItem),
  updateItem: invoke(SLP_BROWSER_INVOKE_CHANNELS.updateItem, UpdateItemInput, BrowserItem),
  moveItem: invoke(SLP_BROWSER_INVOKE_CHANNELS.moveItem, MoveItemInput, BrowserItem),
  archiveItems: invoke(SLP_BROWSER_INVOKE_CHANNELS.archiveItems, BrowserItemIdsInput, Schema.Void),
  restoreItem: invoke(SLP_BROWSER_INVOKE_CHANNELS.restoreItem, BrowserItemInput, BrowserItem),
  deleteItems: invoke(SLP_BROWSER_INVOKE_CHANNELS.deleteItems, BrowserItemIdsInput, Schema.Void),
  resetItemToPinnedUrl: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.resetItemToPinnedUrl,
    BrowserItemInput,
    BrowserItem,
  ),
  searchArchivedItems: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.searchArchivedItems,
    SearchArchivedItemsInput,
    Schema.Array(BrowserItem),
  ),
  searchSuggestions: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.searchSuggestions,
    SearchSuggestionsInput,
    Schema.Array(Schema.String),
  ),

  createSplit: invoke(SLP_BROWSER_INVOKE_CHANNELS.createSplit, CreateSplitInput, Split),
  updateSplit: invoke(SLP_BROWSER_INVOKE_CHANNELS.updateSplit, UpdateSplitInput, Split),
  dissolveSplit: invoke(SLP_BROWSER_INVOKE_CHANNELS.dissolveSplit, SplitInput, Schema.Void),

  activateItem: invoke(SLP_BROWSER_INVOKE_CHANNELS.activateItem, ActivateItemInput, WakeItemResult),
  activateSpace: invoke(SLP_BROWSER_INVOKE_CHANNELS.activateSpace, ActivateSpaceInput, Schema.Void),
  wakeItem: invoke(SLP_BROWSER_INVOKE_CHANNELS.wakeItem, BrowserItemInput, WakeItemResult),
  sleepItem: invoke(SLP_BROWSER_INVOKE_CHANNELS.sleepItem, BrowserItemInput, Schema.Void),
  reopenClosedItem: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.reopenClosedItem,
    BrowserWindowInput,
    Schema.NullOr(BrowserItem),
  ),

  openBrowserWindow: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.openBrowserWindow,
    OpenBrowserWindowInput,
    BrowserWindowState,
  ),
  openLittleWindow: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.openLittleWindow,
    OpenLittleWindowInput,
    BrowserWindowState,
  ),
  updateWindow: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.updateWindow,
    UpdateWindowInput,
    BrowserWindowState,
  ),
  closeWindow: invoke(SLP_BROWSER_INVOKE_CHANNELS.closeWindow, BrowserWindowInput, Schema.Void),
  setWindowChrome: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.setWindowChrome,
    WindowChromeInput,
    WindowChromeState,
  ),
  moveLittleToSpace: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.moveLittleToSpace,
    MoveLittleToSpaceInput,
    BrowserItem,
  ),
  moveItemToWindow: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.moveItemToWindow,
    MoveItemToWindowInput,
    Schema.Void,
  ),
  focusT3Window: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.focusT3Window,
    Schema.optional(BrowserThreadRef),
    Schema.Void,
  ),

  searchHistory: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.searchHistory,
    SearchHistoryInput,
    SearchHistoryResult,
  ),
  clearHistory: invoke(SLP_BROWSER_INVOKE_CHANNELS.clearHistory, ClearHistoryInput, Schema.Void),

  listProfiles: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.listProfiles,
    Schema.Void,
    Schema.Array(BrowserProfile),
  ),
  getSettings: invoke(SLP_BROWSER_INVOKE_CHANNELS.getSettings, Schema.Void, BrowserSettings),
  setSettings: invoke(SLP_BROWSER_INVOKE_CHANNELS.setSettings, BrowserSettings, BrowserSettings),
  getAgentContextSettings: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.getAgentContextSettings,
    Schema.Void,
    AgentContextSettings,
  ),
  setAgentContextSettings: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.setAgentContextSettings,
    AgentContextSettings,
    AgentContextSettings,
  ),
  bootstrapAgentProject: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.bootstrapAgentProject,
    Schema.Void,
    AgentProjectBootstrapResult,
  ),

  detectArc: invoke(SLP_BROWSER_INVOKE_CHANNELS.detectArc, Schema.Void, ArcInstallDetection),
  importArc: invoke(SLP_BROWSER_INVOKE_CHANNELS.importArc, ArcImportOptions, ArcImportResult),
  pickPasswordFile: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.pickPasswordFile,
    Schema.Void,
    Schema.NullOr(TrimmedNonEmptyString),
  ),

  listCredentials: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.listCredentials,
    ListCredentialsInput,
    Schema.Array(SavedCredential),
  ),
  deleteCredential: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.deleteCredential,
    CredentialInput,
    Schema.Void,
  ),
  respondToCredentialSavePrompt: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.respondToCredentialSavePrompt,
    RespondToCredentialSavePromptInput,
    Schema.Void,
  ),

  getAgentActivity: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.getAgentActivity,
    Schema.Void,
    AgentActivitySnapshot,
  ),
  setServerTab: invoke(SLP_BROWSER_INVOKE_CHANNELS.setServerTab, SetServerTabInput, Schema.Void),
  lendTab: invoke(SLP_BROWSER_INVOKE_CHANNELS.lendTab, LendTabInput, AgentLease),
  returnTab: invoke(SLP_BROWSER_INVOKE_CHANNELS.returnTab, AgentLeaseInput, Schema.Void),
  respondToLendRequest: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.respondToLendRequest,
    RespondToLendRequestInput,
    Schema.Void,
  ),
  takeOver: invoke(SLP_BROWSER_INVOKE_CHANNELS.takeOver, AgentLeaseInput, Schema.Void),
  handBack: invoke(SLP_BROWSER_INVOKE_CHANNELS.handBack, AgentLeaseInput, Schema.Void),
  stopLease: invoke(SLP_BROWSER_INVOKE_CHANNELS.stopLease, AgentLeaseInput, Schema.Void),
  reloadForAgent: invoke(SLP_BROWSER_INVOKE_CHANNELS.reloadForAgent, AgentLeaseInput, Schema.Void),
  stopAllAgents: invoke(SLP_BROWSER_INVOKE_CHANNELS.stopAllAgents, Schema.Void, Schema.Void),
  stopAgent: invoke(SLP_BROWSER_INVOKE_CHANNELS.stopAgent, StopAgentInput, Schema.Void),
  listPendingAgentRequests: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.listPendingAgentRequests,
    Schema.Void,
    PendingAgentRequests,
  ),
  listAgentGrants: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.listAgentGrants,
    Schema.Void,
    ListAgentGrantsResult,
  ),
  resumeAgentGrant: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.resumeAgentGrant,
    AgentGrantInput,
    Schema.Void,
  ),
  revokeAgentGrant: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.revokeAgentGrant,
    AgentGrantInput,
    Schema.Void,
  ),
  resolveHandoff: invoke(
    SLP_BROWSER_INVOKE_CHANNELS.resolveHandoff,
    ResolveHandoffInput,
    Schema.Void,
  ),
  listAudit: invoke(SLP_BROWSER_INVOKE_CHANNELS.listAudit, ListAuditInput, ListAuditResult),
  clearAudit: invoke(SLP_BROWSER_INVOKE_CHANNELS.clearAudit, Schema.Void, Schema.Void),
} as const satisfies {
  readonly [K in keyof typeof SLP_BROWSER_INVOKE_CHANNELS]: InvokeSpec<Schema.Top, Schema.Top>;
};

export type SlpBrowserInvokeName = keyof typeof SLP_BROWSER_INVOKE;

interface EventSpec<P extends Schema.Top> {
  readonly channel: SlpBrowserChannel;
  readonly payload: P;
}

const event = <P extends Schema.Top>(channel: SlpBrowserChannel, payload: P): EventSpec<P> => ({
  channel,
  payload,
});

/** Every push from main to the shell renderer (`webContents.send(channel, payload)`). */
export const SLP_BROWSER_EVENTS = {
  storeChanged: event(SLP_BROWSER_EVENT_CHANNELS.storeChanged, BrowserStoreEvent),
  openRequest: event(SLP_BROWSER_EVENT_CHANNELS.openRequest, BrowserOpenRequest),
  shellCommand: event(SLP_BROWSER_EVENT_CHANNELS.shellCommand, BrowserShellCommandEvent),
  agentActivityChanged: event(
    SLP_BROWSER_EVENT_CHANNELS.agentActivityChanged,
    AgentActivitySnapshot,
  ),
  lendRequest: event(SLP_BROWSER_EVENT_CHANNELS.lendRequest, AgentLendRequest),
  lendRequestSettled: event(
    SLP_BROWSER_EVENT_CHANNELS.lendRequestSettled,
    Schema.Struct({ requestId: AgentRequestId }),
  ),
  handoff: event(SLP_BROWSER_EVENT_CHANNELS.handoff, AgentHandoff),
  handoffSettled: event(
    SLP_BROWSER_EVENT_CHANNELS.handoffSettled,
    Schema.Struct({ handoffId: AgentRequestId, outcome: AgentHandoffOutcome }),
  ),
  credentialSavePrompt: event(
    SLP_BROWSER_EVENT_CHANNELS.credentialSavePrompt,
    CredentialSavePrompt,
  ),
  importProgress: event(SLP_BROWSER_EVENT_CHANNELS.importProgress, ArcImportProgress),
} as const satisfies {
  readonly [K in keyof typeof SLP_BROWSER_EVENT_CHANNELS]: EventSpec<Schema.Top>;
};

export type SlpBrowserEventName = keyof typeof SLP_BROWSER_EVENTS;

type InvokeMethod<Spec> =
  Spec extends InvokeSpec<infer I, infer O>
    ? [I["Type"]] extends [void]
      ? () => Promise<O["Type"]>
      : (input: I["Type"]) => Promise<O["Type"]>
    : never;

export type SlpBrowserInvokeMethods = {
  readonly [K in SlpBrowserInvokeName]: InvokeMethod<(typeof SLP_BROWSER_INVOKE)[K]>;
};

export type SlpBrowserEventListeners = {
  readonly [K in SlpBrowserEventName as SlpBrowserEventListenerName<K>]: (
    listener: (payload: (typeof SLP_BROWSER_EVENTS)[K]["payload"]["Type"]) => void,
  ) => () => void;
};

/** The fork's renderer API. Absent on web, mobile and stock T3 desktop builds. */
export interface SlpBrowserBridge extends SlpBrowserInvokeMethods, SlpBrowserEventListeners {
  readonly contractVersion: typeof SLP_BROWSER_CONTRACT_VERSION;
}

declare module "../ipc.ts" {
  interface DesktopBridge {
    readonly slpBrowser?: SlpBrowserBridge;
  }
}
