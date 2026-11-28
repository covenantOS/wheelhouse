import * as NodeSqlite from "node:sqlite";

import * as Context from "effect/Context";
import { SecureRandom } from "effect/crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import type {
  AgentAuditEntry,
  BrowserItem,
  BrowserItemId,
  BrowserItemLiveState,
  BrowserStoreChange,
  BrowserStoreEvent,
  BrowserTabSleepState,
  BrowserWindowState,
  BrowserWindowId,
  ClearHistoryInput,
  CreateItemInput,
  CreateSpaceInput,
  CreateSplitInput,
  CredentialId,
  DeleteSpaceInput,
  ListAuditInput,
  ListAuditResult,
  MoveItemInput,
  MoveSpaceInput,
  SavedCredential,
  SearchArchivedItemsInput,
  SearchHistoryInput,
  SearchHistoryResult,
  Space,
  SpaceId,
  Split,
  SplitId,
  UpdateItemInput,
  UpdateSpaceInput,
  UpdateSplitInput,
} from "@t3tools/contracts";
import {
  AgentContextSettings,
  BrowserItem as BrowserItemSchema,
  BrowserSettings,
  BrowserStoreSnapshot,
  BrowserTabSleepState as BrowserTabSleepStateSchema,
  BrowserWindowState as BrowserWindowStateSchema,
  DEFAULT_AGENT_CONTEXT_SETTINGS,
  DEFAULT_BROWSER_SETTINGS,
  HISTORY_TEXT_MAX_CHARS,
  Space as SpaceSchema,
  Split as SplitSchema,
} from "@t3tools/contracts";

import { isWheelhouseGhostPartition } from "@t3tools/shared/keystonePolicy";
import * as DesktopAppIdentity from "../../../app/DesktopAppIdentity.ts";
import { BROWSER_STORE_MIGRATIONS } from "./migrations.ts";

const WRITE_COALESCE_MS = 250;
const CLOSED_ITEMS_PER_SPACE = 25;
const AUDIT_KEEP_ROWS = 2_000;

export class SlpBrowserStoreError extends Schema.TaggedError<SlpBrowserStoreError>()(
  "SlpBrowserStoreError",
  { operation: Schema.String, message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export class SlpBrowserNotFound extends Schema.TaggedError<SlpBrowserNotFound>()(
  "SlpBrowserNotFound",
  { entity: Schema.String, id: Schema.String },
) {
  override get message(): string {
    return `${this.entity} ${this.id} was not found.`;
  }
}

export class SlpBrowserConstraint extends Schema.TaggedError<SlpBrowserConstraint>()(
  "SlpBrowserConstraint",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export type SlpBrowserStoreFailure =
  | SlpBrowserStoreError
  | SlpBrowserNotFound
  | SlpBrowserConstraint;

const isStoreError = Schema.is(SlpBrowserStoreError);
const isNotFound = Schema.is(SlpBrowserNotFound);
const isConstraint = Schema.is(SlpBrowserConstraint);

const decodeSpace = Schema.decodeUnknownSync(SpaceSchema);
const decodeItem = Schema.decodeUnknownSync(BrowserItemSchema);
const decodeSplit = Schema.decodeUnknownSync(SplitSchema);
const decodeWindow = Schema.decodeUnknownSync(BrowserWindowStateSchema);
const decodeSettings = Schema.decodeUnknownSync(BrowserSettings);
const decodeAgentContext = Schema.decodeUnknownSync(AgentContextSettings);
const decodeSleepState = Schema.decodeUnknownSync(BrowserTabSleepStateSchema);
const decodeSnapshot = Schema.decodeUnknownSync(BrowserStoreSnapshot);

const DEFAULT_FAVORITES_PROFILE_ID = "default";

/** The readable text a visit keeps: whitespace collapsed and capped, as the history index reads it. */
const readableHistoryText = (raw: string): string =>
  raw.replace(/\s+/g, " ").trim().slice(0, HISTORY_TEXT_MAX_CHARS);

const newId = (prefix: string) =>
  `${prefix}_${SecureRandom.uuidV4Unsafe().replaceAll("-", "").slice(0, 20)}`;

const nowIso = () => DateTime.formatIso(DateTime.nowUnsafe());

const asJson = (value: unknown): string => JSON.stringify(value);
const parseJson = <A>(value: string | null | undefined): A | null =>
  value === null || value === undefined ? null : (JSON.parse(value) as A);

type Row = Record<string, NodeSqlite.SQLOutputValue>;
type Db = NodeSqlite.DatabaseSync;

const rowSpace = (row: Row): Space =>
  decodeSpace({
    id: row.id,
    name: row.name,
    icon: row.icon ?? null,
    color: row.color ?? null,
    profileId: row.profileId,
    position: row.position,
    archiveAfterMs: row.archiveAfterMs,
    searchEngine: row.searchEngine,
    createdAt: row.createdAt,
  });

const rowItem = (row: Row): BrowserItem =>
  decodeItem({
    id: row.id,
    kind: row.kind,
    spaceId: row.spaceId ?? null,
    profileId: row.profileId ?? null,
    liveFolder: parseJson(row.liveFolder as string | null),
    parentId: row.parentId ?? null,
    position: row.position,
    url: row.url ?? null,
    title: row.title,
    customTitle: row.customTitle ?? null,
    faviconUrl: row.faviconUrl ?? null,
    pinnedUrl: row.pinnedUrl ?? null,
    keepAwake: row.keepAwake === 1,
    collapsed: row.collapsed === 1,
    openerItemId: row.openerItemId ?? null,
    createdAt: row.createdAt,
    lastShownAt: row.lastShownAt ?? null,
    archivedAt: row.archivedAt ?? null,
    ...(typeof row.ghostPartition === "string" && row.ghostPartition.length > 0
      ? { ghostPartition: row.ghostPartition }
      : {}),
    ...(row.ghostQuarantined === 1 ? { ghostQuarantined: true } : {}),
  });

const rowSplit = (row: Row): Split =>
  decodeSplit({
    id: row.id,
    spaceId: row.spaceId,
    layout: row.layout,
    paneItemIds: parseJson(row.paneItemIds as string),
    ratios: parseJson(row.ratios as string),
  });

const rowWindow = (row: Row): BrowserWindowState =>
  decodeWindow({
    id: row.id,
    kind: row.kind,
    bounds: parseJson(row.bounds as string | null),
    maximized: row.maximized === 1,
    activeSpaceId: row.activeSpaceId ?? null,
    activeItemId: row.activeItemId ?? null,
    sidebarWidth: row.sidebarWidth,
    sidebarCollapsed: row.sidebarCollapsed === 1,
    panelOpen: row.panelOpen === 1,
    panelWidth: row.panelWidth,
    panelThread: parseJson(row.panelThread as string | null),
  });

const rowCredential = (row: Row): SavedCredential => ({
  id: row.id as CredentialId,
  origin: row.origin as SavedCredential["origin"],
  username: row.username as string,
  source: row.source as SavedCredential["source"],
  createdAt: row.createdAt as SavedCredential["createdAt"],
  lastUsedAt: (row.lastUsedAt as string | null) ?? null,
});

const rowAudit = (row: Row): AgentAuditEntry => ({
  id: Number(row.id),
  at: row.at as AgentAuditEntry["at"],
  operation: row.operation as AgentAuditEntry["operation"],
  toolName: (row.toolName as AgentAuditEntry["toolName"] | null) ?? null,
  result: row.result as AgentAuditEntry["result"],
  reason: (row.reason as AgentAuditEntry["reason"] | null) ?? null,
  principalLabel: row.principalLabel as string,
  environmentId: (row.environmentId as AgentAuditEntry["environmentId"] | null) ?? null,
  threadId: (row.threadId as AgentAuditEntry["threadId"] | null) ?? null,
  clientId: (row.clientId as AgentAuditEntry["clientId"] | null) ?? null,
  itemId: (row.itemId as AgentAuditEntry["itemId"] | null) ?? null,
  origin: (row.origin as AgentAuditEntry["origin"] | null) ?? null,
});

export interface ClosedItemSnapshot {
  readonly id?: string | null;
  readonly url: string;
  readonly title: string;
  readonly customTitle: string | null;
  readonly faviconUrl: string | null;
  readonly kind?: string | null;
  readonly ghost?: boolean | null;
  readonly ephemeral?: boolean | null;
  readonly ghostPartition?: string | null;
  readonly quarantined?: boolean | null;
}

const isDurableGhostClosedSnapshot = (snapshot: ClosedItemSnapshot): boolean =>
  snapshot.ghost === true ||
  snapshot.ephemeral === true ||
  (typeof snapshot.ghostPartition === "string" && snapshot.ghostPartition.trim().length > 0) ||
  (typeof snapshot.id === "string" && snapshot.id.trim().toLowerCase().startsWith("ghost"));

export const isGhostOrQuarantinedClosedSnapshot = (snapshot: ClosedItemSnapshot): boolean =>
  isDurableGhostClosedSnapshot(snapshot) ||
  snapshot.quarantined === true ||
  snapshot.kind === "agent";

export interface SlpBrowserStoreService {
  /** The committed revision a client last saw; each flush batch adds one. */
  readonly snapshot: () => Effect.Effect<BrowserStoreSnapshot, SlpBrowserStoreFailure>;
  readonly subscribeEvents: (
    listener: (event: BrowserStoreEvent) => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly subscribeAdblockFlags: (
    listener: (spaceId: SpaceId, enabled: boolean) => void,
  ) => Effect.Effect<void, never, Scope.Scope>;

  readonly createSpace: (input: CreateSpaceInput) => Effect.Effect<Space, SlpBrowserStoreFailure>;
  readonly updateSpace: (input: UpdateSpaceInput) => Effect.Effect<Space, SlpBrowserStoreFailure>;
  readonly deleteSpace: (input: DeleteSpaceInput) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly moveSpace: (input: MoveSpaceInput) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly getSpace: (spaceId: SpaceId) => Effect.Effect<Space, SlpBrowserStoreFailure>;
  readonly listSpaces: () => Effect.Effect<ReadonlyArray<Space>, SlpBrowserStoreFailure>;

  readonly isSpaceAdblockEnabled: (spaceId: SpaceId) => boolean;
  readonly setSpaceAdblockEnabled: (
    spaceId: SpaceId,
    enabled: boolean,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;

  readonly createItem: (
    input: CreateItemInput,
    options?: { readonly allowGlobalToday?: boolean | undefined },
  ) => Effect.Effect<BrowserItem, SlpBrowserStoreFailure>;
  readonly updateItem: (
    input: UpdateItemInput,
  ) => Effect.Effect<BrowserItem, SlpBrowserStoreFailure>;
  readonly updateItemLive: (
    itemId: BrowserItemId,
    patch: {
      readonly url?: string | null;
      readonly title?: string;
      readonly faviconUrl?: string | null;
    },
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly moveItem: (input: MoveItemInput) => Effect.Effect<BrowserItem, SlpBrowserStoreFailure>;
  readonly archiveItems: (
    itemIds: ReadonlyArray<BrowserItemId>,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly restoreItem: (
    itemId: BrowserItemId,
  ) => Effect.Effect<BrowserItem, SlpBrowserStoreFailure>;
  readonly deleteItems: (
    itemIds: ReadonlyArray<BrowserItemId>,
  ) => Effect.Effect<ReadonlyArray<BrowserItemId>, SlpBrowserStoreFailure>;
  readonly resetItemToPinnedUrl: (
    itemId: BrowserItemId,
  ) => Effect.Effect<BrowserItem, SlpBrowserStoreFailure>;
  readonly searchArchivedItems: (
    input: SearchArchivedItemsInput,
  ) => Effect.Effect<ReadonlyArray<BrowserItem>, SlpBrowserStoreFailure>;
  readonly getItem: (itemId: BrowserItemId) => Effect.Effect<BrowserItem, SlpBrowserStoreFailure>;
  readonly touchItemShown: (
    itemId: BrowserItemId,
    at?: string,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;

  readonly createSplit: (input: CreateSplitInput) => Effect.Effect<Split, SlpBrowserStoreFailure>;
  readonly updateSplit: (input: UpdateSplitInput) => Effect.Effect<Split, SlpBrowserStoreFailure>;
  readonly dissolveSplit: (splitId: SplitId) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly getSplit: (splitId: SplitId) => Effect.Effect<Split, SlpBrowserStoreFailure>;
  readonly listSplits: () => Effect.Effect<ReadonlyArray<Split>, SlpBrowserStoreFailure>;
  readonly splitIdsForItem: (
    itemId: BrowserItemId,
  ) => Effect.Effect<ReadonlyArray<SplitId>, SlpBrowserStoreFailure>;
  readonly stripItemFromSplits: (
    itemId: BrowserItemId,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;

  readonly upsertWindowRow: (
    state: BrowserWindowState,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly patchWindowRow: (
    windowId: BrowserWindowId,
    patch: Partial<
      Pick<
        BrowserWindowState,
        | "bounds"
        | "maximized"
        | "activeSpaceId"
        | "activeItemId"
        | "sidebarWidth"
        | "sidebarCollapsed"
        | "panelOpen"
        | "panelWidth"
        | "panelThread"
      >
    >,
  ) => Effect.Effect<BrowserWindowState, SlpBrowserStoreFailure>;
  readonly removeWindowRow: (
    windowId: BrowserWindowId,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly getWindowRow: (
    windowId: BrowserWindowId,
  ) => Effect.Effect<BrowserWindowState, SlpBrowserStoreFailure>;
  readonly listWindowRows: () => Effect.Effect<
    ReadonlyArray<BrowserWindowState>,
    SlpBrowserStoreFailure
  >;

  readonly applyLive: (live: BrowserItemLiveState) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly liveStates: () => Effect.Effect<
    ReadonlyArray<BrowserItemLiveState>,
    SlpBrowserStoreFailure
  >;

  readonly saveSleepState: (
    itemId: BrowserItemId,
    state: BrowserTabSleepState | null,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly getSleepState: (
    itemId: BrowserItemId,
  ) => Effect.Effect<BrowserTabSleepState | null, SlpBrowserStoreFailure>;

  readonly recordVisit: (input: {
    readonly url: string;
    readonly title: string;
    readonly transition: string;
    readonly visitedAt?: string;
    /** The page's readable text; written beside the visit and indexed for search. */
    readonly text?: string;
  }) => Effect.Effect<number, SlpBrowserStoreFailure>;
  readonly searchHistory: (
    input: SearchHistoryInput,
  ) => Effect.Effect<SearchHistoryResult, SlpBrowserStoreFailure>;
  /** Timed variant for the perf test; identical matches plus elapsed measurement in app code. */
  readonly searchHistoryTimed: (
    input: SearchHistoryInput,
  ) => Effect.Effect<
    { readonly matches: ReadonlyArray<unknown>; readonly elapsedMs: number },
    SlpBrowserStoreFailure
  >;
  readonly clearHistory: (input: ClearHistoryInput) => Effect.Effect<void, SlpBrowserStoreFailure>;

  readonly upsertCredential: (input: {
    readonly origin: string;
    readonly username: string;
    readonly secret: Uint8Array;
    readonly source: SavedCredential["source"];
  }) => Effect.Effect<SavedCredential, SlpBrowserStoreFailure>;
  readonly listCredentials: (
    origin?: string,
  ) => Effect.Effect<ReadonlyArray<SavedCredential>, SlpBrowserStoreFailure>;
  readonly getCredentialSecret: (
    credentialId: CredentialId,
  ) => Effect.Effect<Uint8Array, SlpBrowserStoreFailure>;
  readonly touchCredentialUsed: (
    credentialId: CredentialId,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly credentialExistsFor: (origin: string, username: string) => boolean;
  readonly listNeverSaveOrigins: () => Effect.Effect<ReadonlyArray<string>, SlpBrowserStoreFailure>;
  readonly addNeverSaveOrigin: (origin: string) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly deleteCredential: (
    credentialId: CredentialId,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;

  readonly appendAudit: (
    entry: Omit<AgentAuditEntry, "id">,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly listAudit: (
    input: ListAuditInput,
  ) => Effect.Effect<ListAuditResult, SlpBrowserStoreFailure>;
  readonly clearAudit: () => Effect.Effect<void, SlpBrowserStoreFailure>;

  readonly pushClosedItem: (
    spaceId: SpaceId,
    snapshot: ClosedItemSnapshot,
  ) => Effect.Effect<void, SlpBrowserStoreFailure>;
  readonly popClosedItem: (
    spaceId: SpaceId,
  ) => Effect.Effect<ClosedItemSnapshot | null, SlpBrowserStoreFailure>;

  readonly getSettings: () => Effect.Effect<BrowserSettings, SlpBrowserStoreFailure>;
  readonly setSettings: (
    settings: BrowserSettings,
  ) => Effect.Effect<BrowserSettings, SlpBrowserStoreFailure>;
  readonly getAgentContextSettings: () => Effect.Effect<
    AgentContextSettings,
    SlpBrowserStoreFailure
  >;
  readonly setAgentContextSettings: (
    settings: AgentContextSettings,
  ) => Effect.Effect<AgentContextSettings, SlpBrowserStoreFailure>;

  /** Archives today items past their space's archiveAfterMs. Returns the archived ids. */
  readonly archiveSweep: (
    now?: string,
  ) => Effect.Effect<ReadonlyArray<BrowserItemId>, SlpBrowserStoreFailure>;
  /** Force the pending write batch to commit and emit. Called on quit and after mutates in tests. */
  readonly flush: () => Effect.Effect<void, SlpBrowserStoreError>;
  /** Exposed for the Arc importer: run a batch of writes as one commit. */
  readonly mutateImport: <A>(fn: () => A) => Effect.Effect<A, SlpBrowserStoreFailure>;
}

export class SlpBrowserStore extends Context.Service<SlpBrowserStore, SlpBrowserStoreService>()(
  "@t3tools/desktop/fork/browser/store/BrowserStore/SlpBrowserStore",
) {}

/** What other desktop modules may do on the store's connection: statements, never transactions. */
export type SlpBrowserConnection = Pick<NodeSqlite.DatabaseSync, "exec" | "prepare">;

/**
 * The one connection to `browser.sqlite`: the store holds a write transaction open between
 * coalesced flushes, so a second connection fails with "database is locked". Statements made
 * meanwhile commit with it within WRITE_COALESCE_MS. Never BEGIN, COMMIT or close it.
 */
export class SlpBrowserDatabase extends Context.Service<
  SlpBrowserDatabase,
  { readonly connection: SlpBrowserConnection }
>()("@t3tools/desktop/fork/browser/store/BrowserStore/SlpBrowserDatabase") {}

interface OpenStoreOptions {
  readonly database?: NodeSqlite.DatabaseSync;
  readonly filePath?: string;
  /** Flush immediately after every mutation instead of on the 250 ms timer. For tests. */
  readonly eagerFlush?: boolean;
}

const LIKE_ESCAPE = /[%_\\]/g;
const likePattern = (query: string) => `%${query.replace(LIKE_ESCAPE, (char) => `\\${char}`)}%`;

const makeStore = Effect.fn("SlpBrowserStore.make")(function* (
  options: OpenStoreOptions,
): Effect.fn.Return<
  { readonly service: SlpBrowserStoreService; readonly connection: SlpBrowserConnection },
  SlpBrowserStoreError,
  Scope.Scope | FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  let db: Db;
  if (options.database !== undefined) {
    db = options.database;
  } else {
    const filePath = options.filePath ?? ":memory:";
    if (filePath !== ":memory:") {
      yield* fs
        .makeDirectory(path.dirname(filePath), { recursive: true })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SlpBrowserStoreError({ operation: "mkdir", message: String(cause), cause }),
          ),
        );
    }
    db = yield* Effect.try({
      try: () => new NodeSqlite.DatabaseSync(filePath),
      catch: (cause) =>
        new SlpBrowserStoreError({ operation: "open", message: String(cause), cause }),
    });
  }

  yield* Effect.acquireRelease(
    Effect.try({
      try: () => {
        db.exec("PRAGMA busy_timeout = 5000");
        db.exec("PRAGMA journal_mode = WAL");
        db.exec("PRAGMA synchronous = NORMAL");
        db.exec("PRAGMA foreign_keys = ON");
        return db;
      },
      catch: (cause) =>
        new SlpBrowserStoreError({ operation: "pragma", message: String(cause), cause }),
    }),
    () =>
      Effect.sync(() => {
        flushNow();
        db.close();
      }),
  );

  const sqlite = <A>(operation: string, fn: () => A): A => {
    try {
      return fn();
    } catch (cause) {
      throw new SlpBrowserStoreError({ operation, message: String(cause), cause });
    }
  };

  const metaGet = (key: string): string | null => {
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
      return row === undefined ? null : (row.value as string);
    } catch {
      // The meta table does not exist until the first migration runs.
      return null;
    }
  };
  const metaSet = (key: string, value: string): void => {
    sqlite("meta.set", () => {
      db.prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(key, value);
    });
  };

  const appliedVersion = Number(metaGet("schema_version") ?? "0");
  sqlite("migrate", () => {
    for (const migration of BROWSER_STORE_MIGRATIONS) {
      if (migration.version <= appliedVersion) continue;
      db.exec("BEGIN");
      try {
        db.exec(migration.sql);
        db.prepare(
          "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ).run(String(migration.version));
        db.exec("COMMIT");
      } catch (cause) {
        db.exec("ROLLBACK");
        throw cause;
      }
    }
  });

  let revision = Number(metaGet("revision") ?? "0");

  let txOpen = false;
  let savepointCounter = 0;
  const pendingChanges: BrowserStoreChange[] = [];
  const listeners = new Set<(event: BrowserStoreEvent) => void>();
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const adblockListeners = new Set<(spaceId: SpaceId, enabled: boolean) => void>();
  let flushTimer: Fiber.Fiber<void, never> | null = null;
  const liveMap = new Map<BrowserItemId, BrowserItemLiveState>();

  const beginIfNeeded = () => {
    if (txOpen) return;
    sqlite("tx.begin", () => db.exec("BEGIN IMMEDIATE"));
    txOpen = true;
  };

  let emitQueued = false;

  /** Publishes pending changes as one event. Renderers see a change in the same tick it lands. */
  function emitPending(): void {
    emitQueued = false;
    if (pendingChanges.length === 0) return;
    revision += 1;
    const event: BrowserStoreEvent = {
      revision: revision as BrowserStoreEvent["revision"],
      changes: pendingChanges.splice(0, pendingChanges.length),
    };
    for (const listener of listeners) listener(event);
  }

  function commitNow(): void {
    if (flushTimer !== null) {
      runFork(Fiber.interrupt(flushTimer));
      flushTimer = null;
    }
    if (!txOpen) return;
    sqlite("tx.commit", () => {
      db.prepare(
        "INSERT INTO meta (key, value) VALUES ('revision', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(String(revision));
      db.exec("COMMIT");
    });
    txOpen = false;
  }

  function flushNow(): void {
    emitPending();
    commitNow();
  }

  /**
   * Events go out at the end of the current tick, so a tab or space switch reaches every window
   * at once; the disk commit stays coalesced every WRITE_COALESCE_MS.
   */
  const scheduleFlush = () => {
    if (options.eagerFlush === true) {
      flushNow();
      return;
    }
    if (!emitQueued) {
      emitQueued = true;
      queueMicrotask(emitPending);
    }
    if (flushTimer !== null) return;
    flushTimer = runFork(
      Effect.sleep(WRITE_COALESCE_MS).pipe(
        Effect.andThen(
          Effect.sync(() => {
            flushTimer = null;
            commitNow();
          }),
        ),
      ),
    );
  };

  /** Run a mutation inside the open write transaction; returns its result immediately. */
  const mutate = <A>(
    fn: () => { readonly result: A; readonly changes: ReadonlyArray<BrowserStoreChange> },
  ): A => {
    beginIfNeeded();
    const name = `slp_sp_${savepointCounter++}`;
    sqlite("tx.savepoint", () => db.exec(`SAVEPOINT ${name}`));
    try {
      const { result, changes } = fn();
      sqlite("tx.release", () => db.exec(`RELEASE ${name}`));
      pendingChanges.push(...changes);
      scheduleFlush();
      return result;
    } catch (cause) {
      sqlite("tx.rollback-savepoint", () => {
        db.exec(`ROLLBACK TO ${name}`);
        db.exec(`RELEASE ${name}`);
      });
      throw cause;
    }
  };

  const effect = <A>(fn: () => A): Effect.Effect<A, SlpBrowserStoreFailure> =>
    Effect.suspend(() => {
      try {
        return Effect.succeed(fn());
      } catch (cause) {
        if (isStoreError(cause) || isNotFound(cause) || isConstraint(cause)) {
          return Effect.fail(cause);
        }
        return Effect.fail(
          new SlpBrowserStoreError({ operation: "mutate", message: String(cause), cause }),
        );
      }
    });

  const effectVoid = (fn: () => void): Effect.Effect<void, SlpBrowserStoreFailure> =>
    effect(() => {
      fn();
      return undefined as void;
    });

  const selectSpace = (spaceId: SpaceId): Row | undefined =>
    sqlite(
      "space.get",
      () => db.prepare("SELECT * FROM spaces WHERE id = ?").get(spaceId) as Row | undefined,
    );
  const selectItem = (itemId: BrowserItemId, includeArchived = false): Row | undefined =>
    sqlite(
      "item.get",
      () =>
        (includeArchived
          ? db.prepare("SELECT * FROM items WHERE id = ?").get(itemId)
          : db.prepare("SELECT * FROM items WHERE id = ? AND archivedAt IS NULL").get(itemId)) as
          | Row
          | undefined,
    );
  const selectSplit = (splitId: SplitId): Row | undefined =>
    sqlite(
      "split.get",
      () => db.prepare("SELECT * FROM splits WHERE id = ?").get(splitId) as Row | undefined,
    );
  const selectWindow = (windowId: BrowserWindowId): Row | undefined =>
    sqlite(
      "window.get",
      () => db.prepare("SELECT * FROM windows WHERE id = ?").get(windowId) as Row | undefined,
    );

  const requireSpace = (spaceId: SpaceId): Row => {
    const row = selectSpace(spaceId);
    if (row === undefined) throw new SlpBrowserNotFound({ entity: "space", id: spaceId });
    return row;
  };
  const requireItem = (itemId: BrowserItemId, includeArchived = false): Row => {
    const row = selectItem(itemId, includeArchived);
    if (row === undefined) throw new SlpBrowserNotFound({ entity: "item", id: itemId });
    return row;
  };

  /** Sibling ordering set: same space, same kind, same parent. */
  /** Favorites are siblings per profile; every other kind per space and parent. */
  const siblingRows = (
    spaceId: string | null,
    kind: string,
    parentId: string | null,
    profileId: string | null = null,
  ): Row[] =>
    sqlite(
      "item.siblings",
      () =>
        db
          .prepare(
            `SELECT * FROM items WHERE archivedAt IS NULL AND kind = ?
             AND (spaceId IS ? OR spaceId = ?) AND (parentId IS ? OR parentId = ?)
             AND (? IS NULL OR profileId = ?)
             ORDER BY position ASC, id ASC`,
          )
          .all(kind, spaceId, spaceId, parentId, parentId, profileId, profileId) as Row[],
    );

  const spaceProfileId = (spaceId: string | null): string | null => {
    if (spaceId === null) return null;
    const row = sqlite(
      "space.profile",
      () => db.prepare("SELECT profileId FROM spaces WHERE id = ?").get(spaceId) as Row | undefined,
    );
    return (row?.profileId as string | undefined) ?? null;
  };

  const windowAnchors = (): Map<string, Row> => {
    const anchors = new Map<string, Row>();
    const active = sqlite(
      "window.active",
      () =>
        db
          .prepare("SELECT activeItemId FROM windows WHERE activeItemId IS NOT NULL")
          .all() as Row[],
    );
    for (const row of active) {
      const itemId = row.activeItemId as BrowserItemId;
      const item = selectItem(itemId, true);
      if (item !== undefined) anchors.set(itemId, item);
    }
    return anchors;
  };

  /**
   * The tab a window moves to when its selected item is gone: the next one in the item's group,
   * else the one before, else the tab shown most recently in the window's space. Null shows the
   * space's empty state. `anchor` is the gone item's row (kept for its place in the group).
   */
  const replacementTab = (windowRow: Row, anchor: Row | undefined): string | null => {
    if (anchor !== undefined && anchor.spaceId === null) return null;
    if (anchor !== undefined && anchor.kind !== "folder") {
      const group = siblingRows(
        (anchor.spaceId as string | null) ?? null,
        anchor.kind as string,
        (anchor.parentId as string | null) ?? null,
        (anchor.profileId as string | null) ?? null,
      ).filter((row) => row.kind !== "folder" && row.ghostQuarantined !== 1);
      const position = Number(anchor.position);
      const after = group.find((row) => Number(row.position) >= position);
      if (after !== undefined) return after.id as string;
      const before = group.findLast((row) => Number(row.position) < position);
      if (before !== undefined) return before.id as string;
    }
    const spaceId =
      (windowRow.activeSpaceId as string | null) ?? (anchor?.spaceId as string | null) ?? null;
    if (spaceId === null) return null;
    const recent = sqlite(
      "window.recent",
      () =>
        db
          .prepare(
            `SELECT id FROM items WHERE archivedAt IS NULL AND kind != 'folder' AND ghostQuarantined = 0 AND spaceId = ?
             ORDER BY COALESCE(lastShownAt, createdAt) DESC, id ASC LIMIT 1`,
          )
          .get(spaceId) as Row | undefined,
    );
    return (recent?.id as string | undefined) ?? null;
  };

  /**
   * A window never keeps a selected item that is not in the snapshot: each one that points at a
   * removed, archived, expired, quarantined or unknown item moves to its neighbour (see replacementTab).
   */
  const repairWindowSelections = (
    anchors: ReadonlyMap<string, Row>,
    onlyWindowId?: string,
  ): BrowserWindowState[] => {
    const rows = sqlite(
      "window.dangling",
      () =>
        db
          .prepare(
            `SELECT * FROM windows WHERE activeItemId IS NOT NULL
             AND (? IS NULL OR id = ?)
             AND activeItemId NOT IN (SELECT id FROM items WHERE archivedAt IS NULL AND ghostQuarantined = 0)`,
          )
          .all(onlyWindowId ?? null, onlyWindowId ?? null) as Row[],
    );
    const repaired: BrowserWindowState[] = [];
    for (const row of rows) {
      const goneId = row.activeItemId as string;
      const anchor = anchors.get(goneId) ?? selectItem(goneId as BrowserItemId, true);
      const next = replacementTab(row, anchor);
      sqlite("window.repair", () =>
        db.prepare("UPDATE windows SET activeItemId = ? WHERE id = ?").run(next, row.id as string),
      );
      repaired.push(rowWindow({ ...row, activeItemId: next }));
    }
    return repaired;
  };

  /** Shifts siblings to make room and sets the item's own position. Returns the final index. */
  const insertItemAt = (
    spaceId: string | null,
    kind: string,
    parentId: string | null,
    itemId: string,
    index: number,
    profileId: string | null = null,
  ): { readonly shifted: ReadonlyArray<BrowserItem>; readonly position: number } => {
    const rows = siblingRows(spaceId, kind, parentId, profileId).filter((row) => row.id !== itemId);
    const position = Math.max(0, Math.min(index, rows.length));
    const stmt = db.prepare("UPDATE items SET position = ? WHERE id = ?");
    const shifted: BrowserItem[] = [];
    rows.forEach((row, i) => {
      const next = i < position ? i : i + 1;
      if (row.position !== next) {
        sqlite("item.renumber", () => stmt.run(next, row.id as string));
        shifted.push(rowItem({ ...row, position: next }));
      }
    });
    sqlite("item.position", () =>
      db.prepare("UPDATE items SET position = ? WHERE id = ?").run(position, itemId),
    );
    return { shifted, position };
  };

  const likeEscape = likePattern;

  const ftsQueryFor = (query: string): string =>
    query
      .trim()
      .split(/\s+/)
      .filter((token) => token.length > 0)
      .map((token) => `"${token.replaceAll('"', '""')}"*`)
      .join(" ");

  const service: SlpBrowserStoreService = {
    snapshot: () =>
      effect(() => {
        const spaces = sqlite("snapshot.spaces", () =>
          (db.prepare("SELECT * FROM spaces ORDER BY position ASC, id ASC").all() as Row[]).map(
            rowSpace,
          ),
        );
        const items = sqlite("snapshot.items", () =>
          (
            db
              .prepare("SELECT * FROM items WHERE archivedAt IS NULL ORDER BY position ASC, id ASC")
              .all() as Row[]
          ).map(rowItem),
        );
        const splits = sqlite("snapshot.splits", () =>
          (db.prepare("SELECT * FROM splits").all() as Row[]).map(rowSplit),
        );
        const windows = sqlite("snapshot.windows", () =>
          (db.prepare("SELECT * FROM windows").all() as Row[]).map(rowWindow),
        );
        return decodeSnapshot({
          revision,
          spaces,
          items,
          splits,
          windows,
          live: [...liveMap.values()],
        });
      }),

    subscribeEvents: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          listeners.add(listener);
        }),
        () => Effect.sync(() => listeners.delete(listener)),
      ),

    subscribeAdblockFlags: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          adblockListeners.add(listener);
        }),
        () => Effect.sync(() => adblockListeners.delete(listener)),
      ),

    createSpace: (input) =>
      effect(() =>
        mutate(() => {
          const count = sqlite("space.count", () =>
            Number((db.prepare("SELECT COUNT(*) AS n FROM spaces").get() as Row).n),
          );
          if (count >= 64) {
            throw new SlpBrowserConstraint({ reason: `At most 64 spaces (${count} exist).` });
          }
          const id: SpaceId = input.id ?? (newId("sp") as SpaceId);
          if (selectSpace(id) !== undefined) {
            throw new SlpBrowserConstraint({ reason: `Space ${id} already exists.` });
          }
          const rows = sqlite(
            "space.list",
            () => db.prepare("SELECT * FROM spaces ORDER BY position ASC, id ASC").all() as Row[],
          );
          const index = Math.max(0, Math.min(input.index ?? rows.length, rows.length));
          const shift = db.prepare("UPDATE spaces SET position = ? WHERE id = ?");
          const changed: Space[] = [];
          rows.forEach((row, i) => {
            const position = i < index ? i : i + 1;
            if (row.position !== position) {
              sqlite("space.renumber", () => shift.run(position, row.id as string));
              changed.push(rowSpace({ ...row, position }));
            }
          });
          const space = decodeSpace({
            id,
            name: input.name,
            icon: input.icon ?? null,
            color: input.color ?? null,
            profileId: input.profileId ?? "default",
            position: index,
            archiveAfterMs: input.archiveAfterMs ?? 43_200_000,
            searchEngine: input.searchEngine ?? "google",
            createdAt: nowIso(),
          });
          sqlite("space.insert", () =>
            db
              .prepare(
                "INSERT INTO spaces (id, name, icon, color, profileId, position, archiveAfterMs, searchEngine, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
              )
              .run(
                space.id,
                space.name,
                space.icon,
                space.color,
                space.profileId,
                space.position,
                space.archiveAfterMs,
                space.searchEngine,
                space.createdAt,
              ),
          );
          return {
            result: space,
            changes: [{ _tag: "SpacesUpserted", spaces: [...changed, space] }],
          };
        }),
      ),

    updateSpace: (input) =>
      effect(() =>
        mutate(() => {
          const existing = requireSpace(input.spaceId);
          const merged = decodeSpace({
            ...rowSpace(existing),
            name: input.name ?? (existing.name as string),
            icon: input.icon !== undefined ? input.icon : (existing.icon ?? null),
            color: input.color !== undefined ? input.color : (existing.color ?? null),
            profileId: input.profileId ?? (existing.profileId as string),
            archiveAfterMs: input.archiveAfterMs ?? Number(existing.archiveAfterMs),
            searchEngine: input.searchEngine ?? (existing.searchEngine as string),
          });
          sqlite("space.update", () =>
            db
              .prepare(
                "UPDATE spaces SET name = ?, icon = ?, color = ?, profileId = ?, archiveAfterMs = ?, searchEngine = ? WHERE id = ?",
              )
              .run(
                merged.name,
                merged.icon,
                merged.color,
                merged.profileId,
                merged.archiveAfterMs,
                merged.searchEngine,
                merged.id,
              ),
          );
          return { result: merged, changes: [{ _tag: "SpacesUpserted", spaces: [merged] }] };
        }),
      ),

    deleteSpace: (input) =>
      effect(() =>
        mutate(() => {
          requireSpace(input.spaceId);
          const changes: BrowserStoreChange[] = [];
          const itemRows = sqlite(
            "space.items",
            () => db.prepare("SELECT * FROM items WHERE spaceId = ?").all(input.spaceId) as Row[],
          );
          const moved: BrowserItem[] = [];
          const removed: BrowserItemId[] = [];
          if (input.moveItemsTo !== undefined) {
            const targetSpaceId = input.moveItemsTo;
            requireSpace(targetSpaceId);
            const byGroup = new Map<string, number>();
            for (const row of itemRows) {
              const parentId = (row.parentId as string | null) ?? null;
              const key = `${row.kind}|${parentId ?? ""}`;
              const next =
                byGroup.get(key) ??
                Number(
                  (
                    db
                      .prepare(
                        `SELECT COALESCE(MAX(position) + 1, 0) AS n FROM items
                         WHERE archivedAt IS NULL AND kind = ? AND spaceId = ?
                           AND (parentId IS ? OR parentId = ?)`,
                      )
                      .get(row.kind as string, targetSpaceId, parentId, parentId) as Row
                  ).n,
                );
              byGroup.set(key, next + 1);
              sqlite("item.reassign", () =>
                db
                  .prepare("UPDATE items SET spaceId = ?, position = ? WHERE id = ?")
                  .run(targetSpaceId, next, row.id as string),
              );
              moved.push(rowItem({ ...row, spaceId: targetSpaceId, position: next }));
            }
          } else {
            for (const row of itemRows) {
              sqlite("item.delete", () =>
                db.prepare("DELETE FROM items WHERE id = ?").run(row.id as string),
              );
              removed.push(row.id as BrowserItemId);
            }
          }
          const splitRows = sqlite(
            "space.splits",
            () => db.prepare("SELECT id FROM splits WHERE spaceId = ?").all(input.spaceId) as Row[],
          );
          if (splitRows.length > 0) {
            sqlite("split.delete", () =>
              db.prepare("DELETE FROM splits WHERE spaceId = ?").run(input.spaceId),
            );
            changes.push({
              _tag: "SplitsRemoved",
              splitIds: splitRows.map((row) => row.id as SplitId),
            });
          }
          sqlite("space.delete", () =>
            db.prepare("DELETE FROM spaces WHERE id = ?").run(input.spaceId),
          );
          const remaining = sqlite(
            "space.list",
            () => db.prepare("SELECT * FROM spaces ORDER BY position ASC, id ASC").all() as Row[],
          );
          const shift = db.prepare("UPDATE spaces SET position = ? WHERE id = ?");
          const renumbered: Space[] = [];
          remaining.forEach((row, index) => {
            if (row.position !== index) {
              sqlite("space.renumber", () => shift.run(index, row.id as string));
              renumbered.push(rowSpace({ ...row, position: index }));
            }
          });
          if (moved.length > 0) changes.push({ _tag: "ItemsUpserted", items: moved });
          if (removed.length > 0) changes.push({ _tag: "ItemsRemoved", itemIds: removed });
          changes.push({ _tag: "SpacesRemoved", spaceIds: [input.spaceId] });
          if (renumbered.length > 0) changes.push({ _tag: "SpacesUpserted", spaces: renumbered });
          return { result: undefined as void, changes };
        }),
      ),

    moveSpace: (input) =>
      effect(() =>
        mutate(() => {
          const rows = sqlite(
            "space.list",
            () => db.prepare("SELECT * FROM spaces ORDER BY position ASC, id ASC").all() as Row[],
          );
          const from = rows.findIndex((row) => row.id === input.spaceId);
          if (from === -1) throw new SlpBrowserNotFound({ entity: "space", id: input.spaceId });
          const to = Math.max(0, Math.min(input.index, rows.length - 1));
          const [movedRow] = rows.splice(from, 1);
          rows.splice(to, 0, movedRow!);
          const shift = db.prepare("UPDATE spaces SET position = ? WHERE id = ?");
          const changed: Space[] = [];
          rows.forEach((row, index) => {
            if (row.position !== index) {
              sqlite("space.renumber", () => shift.run(index, row.id as string));
              changed.push(rowSpace({ ...row, position: index }));
            }
          });
          return {
            result: undefined as void,
            changes: changed.length > 0 ? [{ _tag: "SpacesUpserted", spaces: changed }] : [],
          };
        }),
      ),

    getSpace: (spaceId) => effect(() => rowSpace(requireSpace(spaceId))),
    listSpaces: () =>
      effect(() =>
        sqlite("space.list", () =>
          (db.prepare("SELECT * FROM spaces ORDER BY position ASC, id ASC").all() as Row[]).map(
            rowSpace,
          ),
        ),
      ),

    isSpaceAdblockEnabled: (spaceId) =>
      sqlite("adblock.get", () => {
        const row = db
          .prepare("SELECT enabled FROM space_adblock WHERE spaceId = ?")
          .get(spaceId) as Row | undefined;
        return row === undefined ? true : row.enabled === 1;
      }),

    setSpaceAdblockEnabled: (spaceId, enabled) =>
      effectVoid(() => {
        requireSpace(spaceId);
        sqlite("adblock.set", () =>
          db
            .prepare(
              "INSERT INTO space_adblock (spaceId, enabled) VALUES (?, ?) ON CONFLICT(spaceId) DO UPDATE SET enabled = excluded.enabled",
            )
            .run(spaceId, enabled ? 1 : 0),
        );
        for (const listener of adblockListeners) listener(spaceId, enabled);
      }),

    createItem: (input, createOptions) =>
      effect(() =>
        mutate(() => {
          const isFavorite = input.kind === "favorite";
          const allowGlobal = isFavorite || createOptions?.allowGlobalToday === true;
          const spaceId = isFavorite || input.spaceId === undefined ? null : input.spaceId;
          if (!allowGlobal && spaceId === null) {
            throw new SlpBrowserConstraint({
              reason: "Only favorites are created without a space.",
            });
          }
          if (spaceId !== null) requireSpace(spaceId as SpaceId);
          let parentId: string | null = input.parentId ?? null;
          if (parentId !== null) {
            const parent = requireItem(parentId as BrowserItemId);
            if (parent.kind !== "folder") {
              throw new SlpBrowserConstraint({ reason: "parentId must reference a folder." });
            }
            if (parent.spaceId !== spaceId) {
              throw new SlpBrowserConstraint({ reason: "parentId must be in the same space." });
            }
          }
          const openerItemId = input.openerItemId ?? null;
          if (openerItemId !== null) requireItem(openerItemId as BrowserItemId);
          const kind = input.kind;
          let index: number;
          if (input.index !== undefined) {
            index = input.index;
          } else if (openerItemId !== null) {
            const opener = requireItem(openerItemId as BrowserItemId);
            index = Number(opener.position) + 1;
          } else {
            index = kind === "today" ? 0 : Number.MAX_SAFE_INTEGER;
          }
          const id: BrowserItemId = input.id ?? (newId("itm") as BrowserItemId);
          if (selectItem(id, true) !== undefined) {
            throw new SlpBrowserConstraint({ reason: `Item ${id} already exists.` });
          }
          const changes: BrowserStoreChange[] = [];
          const profileId = isFavorite ? (input.profileId ?? DEFAULT_FAVORITES_PROFILE_ID) : null;
          const liveFolder = kind === "folder" ? (input.liveFolder ?? null) : null;
          const { shifted, position } = insertItemAt(spaceId, kind, parentId, id, index, profileId);
          const ghostPartition = input.ghostPartition ?? null;
          if (ghostPartition !== null) {
            if (kind !== "today") {
              throw new SlpBrowserConstraint({
                reason: "Only unpinned today items may use a ghostPartition.",
              });
            }
            if (!isWheelhouseGhostPartition(ghostPartition)) {
              throw new SlpBrowserConstraint({
                reason: "ghostPartition must be a valid non-persistent ghost-* partition.",
              });
            }
          }
          const created = decodeItem({
            id,
            kind,
            spaceId,
            profileId,
            liveFolder,
            parentId,
            position,
            url: input.url ?? null,
            title: input.title ?? "",
            customTitle: input.customTitle ?? null,
            faviconUrl: null,
            pinnedUrl: kind === "pinned" || kind === "favorite" ? (input.url ?? null) : null,
            keepAwake: false,
            collapsed: false,
            openerItemId,
            createdAt: nowIso(),
            lastShownAt: null,
            archivedAt: null,
            ...(ghostPartition !== null ? { ghostPartition } : {}),
          });
          sqlite("item.insert", () =>
            db
              .prepare(
                `INSERT INTO items (id, spaceId, kind, parentId, position, url, title, customTitle,
                   faviconUrl, pinnedUrl, keepAwake, collapsed, openerItemId, createdAt, lastShownAt, archivedAt, sleepState,
                   profileId, liveFolder, ghostPartition)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                created.id,
                created.spaceId,
                created.kind,
                created.parentId,
                created.position,
                created.url,
                created.title,
                created.customTitle,
                created.faviconUrl,
                created.pinnedUrl,
                0,
                0,
                created.openerItemId,
                created.createdAt,
                null,
                null,
                null,
                created.profileId,
                created.liveFolder === null ? null : asJson(created.liveFolder),
                ghostPartition,
              ),
          );
          if (shifted.length > 0) changes.push({ _tag: "ItemsUpserted", items: shifted });
          changes.push({ _tag: "ItemsUpserted", items: [created] });
          return { result: created, changes };
        }),
      ),

    updateItem: (input) =>
      effect(() =>
        mutate(() => {
          const existing = requireItem(input.itemId);
          if (
            ((existing.ghostPartition !== null && existing.ghostPartition !== undefined) ||
              existing.ghostQuarantined === 1) &&
            input.pinnedUrl !== undefined &&
            input.pinnedUrl !== null
          ) {
            throw new SlpBrowserConstraint({
              reason: "Ghost or quarantined tabs cannot be pinned.",
            });
          }
          const merged = decodeItem({
            ...rowItem(existing),
            customTitle:
              input.customTitle !== undefined ? input.customTitle : (existing.customTitle ?? null),
            pinnedUrl:
              input.pinnedUrl !== undefined ? input.pinnedUrl : (existing.pinnedUrl ?? null),
            liveFolder:
              input.liveFolder !== undefined
                ? input.liveFolder
                : (rowItem(existing).liveFolder ?? null),
            keepAwake: input.keepAwake ?? existing.keepAwake === 1,
            collapsed: input.collapsed ?? existing.collapsed === 1,
          });
          sqlite("item.update", () =>
            db
              .prepare(
                "UPDATE items SET customTitle = ?, pinnedUrl = ?, liveFolder = ?, keepAwake = ?, collapsed = ? WHERE id = ?",
              )
              .run(
                merged.customTitle,
                merged.pinnedUrl,
                merged.liveFolder === null ? null : asJson(merged.liveFolder),
                merged.keepAwake ? 1 : 0,
                merged.collapsed ? 1 : 0,
                merged.id,
              ),
          );
          return { result: merged, changes: [{ _tag: "ItemsUpserted", items: [merged] }] };
        }),
      ),

    updateItemLive: (itemId, patch) =>
      effectVoid(() =>
        mutate(() => {
          const existing = selectItem(itemId);
          if (existing === undefined) return { result: undefined, changes: [] };
          const next = {
            url: patch.url !== undefined ? patch.url : (existing.url ?? null),
            title: patch.title !== undefined ? patch.title : (existing.title as string),
            faviconUrl:
              patch.faviconUrl !== undefined ? patch.faviconUrl : (existing.faviconUrl ?? null),
          };
          sqlite("item.live", () =>
            db
              .prepare("UPDATE items SET url = ?, title = ?, faviconUrl = ? WHERE id = ?")
              .run(next.url, next.title, next.faviconUrl, itemId),
          );
          return {
            result: undefined,
            changes: [{ _tag: "ItemsUpserted", items: [rowItem({ ...existing, ...next })] }],
          };
        }),
      ),

    moveItem: (input) =>
      effect(() =>
        mutate(() => {
          const existing = requireItem(input.itemId);
          const oldKind = existing.kind as string;
          const oldSpaceId = (existing.spaceId as string | null) ?? null;
          const oldParentId = (existing.parentId as string | null) ?? null;
          const kind = input.kind ?? oldKind;
          if (
            ((existing.ghostPartition !== null && existing.ghostPartition !== undefined) ||
              existing.ghostQuarantined === 1) &&
            kind !== "today"
          ) {
            throw new SlpBrowserConstraint({
              reason: "Ghost or quarantined tabs cannot become pinned, favorite, or folder items.",
            });
          }
          const oldProfileId = (existing.profileId as string | null) ?? null;
          let spaceId: string | null;
          let parentId: string | null;
          if (kind === "favorite") {
            spaceId = null;
            parentId = null;
          } else {
            spaceId = input.spaceId !== undefined ? input.spaceId : oldSpaceId;
            if (spaceId === null) {
              throw new SlpBrowserConstraint({ reason: "Only favorites live outside a space." });
            }
            requireSpace(spaceId as SpaceId);
            parentId = input.parentId !== undefined ? input.parentId : oldParentId;
            if (parentId !== null) {
              if (parentId === input.itemId) {
                throw new SlpBrowserConstraint({ reason: "An item cannot be its own parent." });
              }
              const parent = requireItem(parentId as BrowserItemId);
              if (parent.kind !== "folder") {
                throw new SlpBrowserConstraint({ reason: "parentId must reference a folder." });
              }
              if (parent.spaceId !== spaceId) {
                throw new SlpBrowserConstraint({ reason: "parentId must be in the same space." });
              }
              // Reject moving a folder into its own descendant.
              let cursor = parent;
              while (cursor.parentId !== null && cursor.parentId !== undefined) {
                if ((cursor.parentId as string) === input.itemId) {
                  throw new SlpBrowserConstraint({
                    reason: "A folder cannot move into its own descendant.",
                  });
                }
                cursor = requireItem(cursor.parentId as BrowserItemId);
              }
            }
          }
          if (kind === "folder" && parentId === null) {
            // top-level folder is fine
          }
          const profileId =
            kind === "favorite"
              ? (input.profileId ??
                (oldKind === "favorite" ? oldProfileId : spaceProfileId(oldSpaceId)) ??
                DEFAULT_FAVORITES_PROFILE_ID)
              : null;
          const changes: BrowserStoreChange[] = [];
          const moved =
            oldKind !== kind ||
            oldSpaceId !== spaceId ||
            oldParentId !== parentId ||
            oldProfileId !== profileId;
          if (moved) {
            // Removing from old sibling group shifts old siblings up.
            const oldRows = siblingRows(oldSpaceId, oldKind, oldParentId, oldProfileId).filter(
              (row) => row.id !== input.itemId,
            );
            const stmt = db.prepare("UPDATE items SET position = ? WHERE id = ?");
            const renumbered: BrowserItem[] = [];
            oldRows.forEach((row, index) => {
              if (row.position !== index) {
                sqlite("item.renumber", () => stmt.run(index, row.id as string));
                renumbered.push(rowItem({ ...row, position: index }));
              }
            });
            // When kind or space changes, splits in the old space must not reference it.
            if (oldSpaceId !== spaceId) {
              const splitRows = sqlite(
                "split.forItem",
                () =>
                  db
                    .prepare("SELECT * FROM splits WHERE spaceId = ?")
                    .all(oldSpaceId as string) as Row[],
              );
              for (const splitRow of splitRows) {
                const paneIds = (parseJson(splitRow.paneItemIds as string) as string[]).filter(
                  (paneId) => paneId !== input.itemId,
                );
                if (
                  paneIds.length !== (parseJson(splitRow.paneItemIds as string) as string[]).length
                ) {
                  if (paneIds.length < 2) {
                    sqlite("split.delete", () =>
                      db.prepare("DELETE FROM splits WHERE id = ?").run(splitRow.id as string),
                    );
                    changes.push({ _tag: "SplitsRemoved", splitIds: [splitRow.id as SplitId] });
                  } else {
                    const ratios = parseJson(splitRow.ratios as string) as number[];
                    const nextRatios =
                      splitRow.layout === "grid"
                        ? ratios.slice(0, 2)
                        : ratios.slice(0, paneIds.length);
                    const sum = nextRatios.reduce((total, ratio) => total + ratio, 0);
                    const normalized = nextRatios.map((ratio) => ratio / sum);
                    const updated = decodeSplit({
                      id: splitRow.id,
                      spaceId: splitRow.spaceId,
                      layout: splitRow.layout,
                      paneItemIds: paneIds,
                      ratios: normalized,
                    });
                    sqlite("split.update", () =>
                      db
                        .prepare("UPDATE splits SET paneItemIds = ?, ratios = ? WHERE id = ?")
                        .run(asJson(paneIds), asJson(normalized), splitRow.id as string),
                    );
                    changes.push({ _tag: "SplitsUpserted", splits: [updated] });
                  }
                }
              }
            }
            if (renumbered.length > 0) changes.push({ _tag: "ItemsUpserted", items: renumbered });
          }
          // Keep pinnedUrl when becoming pinned or favorite.
          const pinnedUrl =
            (kind === "pinned" || kind === "favorite") &&
            (existing.pinnedUrl === null || existing.pinnedUrl === undefined)
              ? (existing.url ?? null)
              : (existing.pinnedUrl ?? null);
          sqlite("item.move", () =>
            db
              .prepare(
                "UPDATE items SET kind = ?, spaceId = ?, parentId = ?, pinnedUrl = ?, profileId = ? WHERE id = ?",
              )
              .run(kind, spaceId, parentId, pinnedUrl, profileId, input.itemId),
          );
          const { shifted } = insertItemAt(
            spaceId,
            kind,
            parentId,
            input.itemId,
            input.index,
            profileId,
          );
          if (shifted.length > 0) changes.push({ _tag: "ItemsUpserted", items: shifted });
          const movedItem = rowItem(requireItem(input.itemId));
          changes.push({ _tag: "ItemsUpserted", items: [movedItem] });
          return { result: movedItem, changes };
        }),
      ),

    archiveItems: (itemIds) =>
      effect(() =>
        mutate(() => {
          const stmt = db.prepare("UPDATE items SET archivedAt = ? WHERE id = ?");
          const at = nowIso();
          const found: BrowserItemId[] = [];
          const anchors = windowAnchors();
          for (const itemId of itemIds) {
            requireItem(itemId);
            sqlite("item.archive", () => stmt.run(at, itemId));
            found.push(itemId);
          }
          const tombstones = found
            .filter((itemId) => liveMap.has(itemId))
            .map((itemId) => {
              liveMap.delete(itemId);
              return {
                itemId,
                tabId: null,
                windowId: null,
                loading: false,
                audible: false,
                muted: false,
                canGoBack: false,
                canGoForward: false,
              } satisfies BrowserItemLiveState;
            });
          const changes: BrowserStoreChange[] = [{ _tag: "ItemsRemoved", itemIds: found }];
          if (tombstones.length > 0) changes.push({ _tag: "LiveUpserted", live: tombstones });
          const repairedWindows = repairWindowSelections(anchors);
          if (repairedWindows.length > 0)
            changes.push({ _tag: "WindowsUpserted", windows: repairedWindows });
          return { result: undefined as void, changes };
        }),
      ),

    restoreItem: (itemId) =>
      effect(() =>
        mutate(() => {
          const row = requireItem(itemId, true);
          if (row.archivedAt === null || row.archivedAt === undefined) {
            return { result: rowItem(row), changes: [] };
          }
          const spaceId = (row.spaceId as string | null) ?? null;
          const kind = row.kind as string;
          const parentId = (row.parentId as string | null) ?? null;
          sqlite("item.unarchive", () =>
            db.prepare("UPDATE items SET archivedAt = NULL WHERE id = ?").run(itemId),
          );
          const { shifted } = insertItemAt(
            spaceId,
            kind,
            parentId,
            itemId,
            Number.MAX_SAFE_INTEGER,
            (row.profileId as string | null) ?? null,
          );
          const item = rowItem(requireItem(itemId));
          const changes: BrowserStoreChange[] = [];
          if (shifted.length > 0) changes.push({ _tag: "ItemsUpserted", items: shifted });
          changes.push({ _tag: "ItemsUpserted", items: [item] });
          return { result: item, changes };
        }),
      ),

    deleteItems: (itemIds) =>
      effect(() =>
        mutate(() => {
          const changes: BrowserStoreChange[] = [];
          const removed = new Set<BrowserItemId>();
          const upserted: BrowserItem[] = [];
          const splitsChanged: Split[] = [];
          const splitsRemoved: SplitId[] = [];
          const queue = [...itemIds];
          const anchors = windowAnchors();
          const tombstones: BrowserItemLiveState[] = [];
          while (queue.length > 0) {
            const itemId = queue.pop()!;
            const row = selectItem(itemId, true);
            if (row === undefined) continue;
            if (removed.has(itemId)) continue;
            // Cascade-delete folder children.
            const children = sqlite(
              "item.children",
              () => db.prepare("SELECT id FROM items WHERE parentId = ?").all(itemId) as Row[],
            );
            for (const child of children) queue.push(child.id as BrowserItemId);
            if (
              row.kind === "today" &&
              row.archivedAt === null &&
              row.url !== null &&
              row.url !== undefined &&
              (row.ghostPartition === null || row.ghostPartition === undefined) &&
              row.ghostQuarantined !== 1
            ) {
              const spaceId = row.spaceId as string | null;
              if (spaceId !== null) {
                sqlite("closed.push", () => {
                  db.prepare(
                    "INSERT INTO closed_items (spaceId, snapshot, closedAt) VALUES (?, ?, ?)",
                  ).run(
                    spaceId,
                    asJson({
                      id: row.id,
                      url: row.url,
                      title: row.title,
                      customTitle: row.customTitle ?? null,
                      faviconUrl: row.faviconUrl ?? null,
                    }),
                    nowIso(),
                  );
                  const stale = db
                    .prepare(
                      "SELECT id FROM closed_items WHERE spaceId = ? ORDER BY id DESC LIMIT -1 OFFSET ?",
                    )
                    .all(spaceId, CLOSED_ITEMS_PER_SPACE) as Row[];
                  for (const staleRow of stale) {
                    db.prepare("DELETE FROM closed_items WHERE id = ?").run(staleRow.id as number);
                  }
                });
              }
            }
            if (liveMap.delete(itemId)) {
              tombstones.push({
                itemId,
                tabId: null,
                windowId: null,
                loading: false,
                audible: false,
                muted: false,
                canGoBack: false,
                canGoForward: false,
              });
            }
            sqlite("item.delete", () => db.prepare("DELETE FROM items WHERE id = ?").run(itemId));
            removed.add(itemId);
            // Close the gap in the sibling group.
            const siblings = siblingRows(
              (row.spaceId as string | null) ?? null,
              row.kind as string,
              (row.parentId as string | null) ?? null,
              (row.profileId as string | null) ?? null,
            );
            const stmt = db.prepare("UPDATE items SET position = ? WHERE id = ?");
            siblings.forEach((sibling, index) => {
              if (sibling.position !== index) {
                sqlite("item.renumber", () => stmt.run(index, sibling.id as string));
                upserted.push(rowItem({ ...sibling, position: index }));
              }
            });
            // Remove the item from any split.
            const splitRows = sqlite(
              "split.all",
              () => db.prepare("SELECT * FROM splits").all() as Row[],
            );
            for (const splitRow of splitRows) {
              const paneIds = parseJson(splitRow.paneItemIds as string) as string[];
              if (!paneIds.includes(itemId)) continue;
              const nextPaneIds = paneIds.filter((paneId) => paneId !== itemId);
              if (nextPaneIds.length < 2) {
                sqlite("split.delete", () =>
                  db.prepare("DELETE FROM splits WHERE id = ?").run(splitRow.id as string),
                );
                splitsRemoved.push(splitRow.id as SplitId);
              } else {
                const ratios = parseJson(splitRow.ratios as string) as number[];
                const kept =
                  splitRow.layout === "grid"
                    ? ratios.slice(0, 2)
                    : ratios.slice(0, nextPaneIds.length);
                const sum = kept.reduce((total, ratio) => total + ratio, 0);
                const normalized = kept.map((ratio) => ratio / sum);
                const updated = decodeSplit({
                  id: splitRow.id,
                  spaceId: splitRow.spaceId,
                  layout: splitRow.layout,
                  paneItemIds: nextPaneIds,
                  ratios: normalized,
                });
                sqlite("split.update", () =>
                  db
                    .prepare("UPDATE splits SET paneItemIds = ?, ratios = ? WHERE id = ?")
                    .run(asJson(nextPaneIds), asJson(normalized), splitRow.id as string),
                );
                splitsChanged.push(updated);
              }
            }
          }
          if (upserted.length > 0) changes.push({ _tag: "ItemsUpserted", items: upserted });
          if (removed.size > 0) changes.push({ _tag: "ItemsRemoved", itemIds: [...removed] });
          if (tombstones.length > 0) changes.push({ _tag: "LiveUpserted", live: tombstones });
          if (splitsChanged.length > 0)
            changes.push({ _tag: "SplitsUpserted", splits: splitsChanged });
          if (splitsRemoved.length > 0)
            changes.push({ _tag: "SplitsRemoved", splitIds: splitsRemoved });
          const repairedWindows = repairWindowSelections(anchors);
          if (repairedWindows.length > 0)
            changes.push({ _tag: "WindowsUpserted", windows: repairedWindows });
          return { result: [...removed], changes };
        }),
      ),

    resetItemToPinnedUrl: (itemId) =>
      effect(() =>
        mutate(() => {
          const row = requireItem(itemId);
          const pinnedUrl = row.pinnedUrl as string | null;
          if (pinnedUrl === null) {
            throw new SlpBrowserConstraint({ reason: "Item has no pinned URL to reset to." });
          }
          sqlite("item.reset", () =>
            db.prepare("UPDATE items SET url = ? WHERE id = ?").run(pinnedUrl, itemId),
          );
          const item = rowItem(requireItem(itemId));
          return { result: item, changes: [{ _tag: "ItemsUpserted", items: [item] }] };
        }),
      ),

    searchArchivedItems: (input) =>
      effect(() => {
        const limit = input.limit ?? 50;
        const pattern = likeEscape(input.query);
        const rows = sqlite(
          "item.searchArchived",
          () =>
            (input.spaceId === undefined
              ? db
                  .prepare(
                    `SELECT * FROM items WHERE archivedAt IS NOT NULL
                     AND (title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\' OR customTitle LIKE ? ESCAPE '\\')
                     ORDER BY COALESCE(lastShownAt, createdAt) DESC LIMIT ?`,
                  )
                  .all(pattern, pattern, pattern, limit)
              : db
                  .prepare(
                    `SELECT * FROM items WHERE archivedAt IS NOT NULL AND spaceId = ?
                     AND (title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\' OR customTitle LIKE ? ESCAPE '\\')
                     ORDER BY COALESCE(lastShownAt, createdAt) DESC LIMIT ?`,
                  )
                  .all(input.spaceId, pattern, pattern, pattern, limit)) as Row[],
        );
        return rows.map(rowItem);
      }),

    getItem: (itemId) => effect(() => rowItem(requireItem(itemId, true))),
    touchItemShown: (itemId, at) =>
      effectVoid(() =>
        mutate(() => {
          const row = selectItem(itemId);
          if (row === undefined) return { result: undefined, changes: [] };
          const shownAt = at ?? nowIso();
          sqlite("item.shown", () =>
            db.prepare("UPDATE items SET lastShownAt = ? WHERE id = ?").run(shownAt, itemId),
          );
          return {
            result: undefined,
            changes: [
              { _tag: "ItemsUpserted", items: [rowItem({ ...row, lastShownAt: shownAt })] },
            ],
          };
        }),
      ),

    createSplit: (input) =>
      effect(() =>
        mutate(() => {
          requireSpace(input.spaceId);
          const paneItemIds = [...new Set(input.paneItemIds)];
          if (
            paneItemIds.length !== input.paneItemIds.length ||
            paneItemIds.length < 2 ||
            paneItemIds.length > 4
          ) {
            throw new SlpBrowserConstraint({ reason: "A split needs 2 to 4 distinct items." });
          }
          for (const paneId of paneItemIds) {
            const row = requireItem(paneId);
            if (row.spaceId !== input.spaceId) {
              throw new SlpBrowserConstraint({
                reason: "Split items must live in the split's space.",
              });
            }
            if (row.kind === "folder") {
              throw new SlpBrowserConstraint({ reason: "Folders cannot be split panes." });
            }
          }
          const id: SplitId = input.id ?? (newId("spl") as SplitId);
          if (selectSplit(id) !== undefined) {
            throw new SlpBrowserConstraint({ reason: `Split ${id} already exists.` });
          }
          const layout = input.layout ?? "row";
          const fraction = 1 / paneItemIds.length;
          const ratios =
            layout === "grid"
              ? [0.5, 0.5]
              : paneItemIds.map((_, i) =>
                  i === paneItemIds.length - 1 ? 1 - fraction * i : fraction,
                );
          const split = decodeSplit({
            id,
            spaceId: input.spaceId,
            layout,
            paneItemIds,
            ratios,
          });
          sqlite("split.insert", () =>
            db
              .prepare(
                "INSERT INTO splits (id, spaceId, layout, paneItemIds, ratios) VALUES (?, ?, ?, ?, ?)",
              )
              .run(
                split.id,
                split.spaceId,
                split.layout,
                asJson(split.paneItemIds),
                asJson(split.ratios),
              ),
          );
          return { result: split, changes: [{ _tag: "SplitsUpserted", splits: [split] }] };
        }),
      ),

    updateSplit: (input) =>
      effect(() =>
        mutate(() => {
          const existing = selectSplit(input.splitId);
          if (existing === undefined)
            throw new SlpBrowserNotFound({ entity: "split", id: input.splitId });
          const paneItemIds =
            input.paneItemIds ?? (parseJson(existing.paneItemIds as string) as BrowserItemId[]);
          const merged = decodeSplit({
            id: existing.id,
            spaceId: existing.spaceId,
            layout: input.layout ?? existing.layout,
            paneItemIds,
            ratios: input.ratios ?? (parseJson(existing.ratios as string) as number[]),
          });
          sqlite("split.update", () =>
            db
              .prepare("UPDATE splits SET layout = ?, paneItemIds = ?, ratios = ? WHERE id = ?")
              .run(merged.layout, asJson(merged.paneItemIds), asJson(merged.ratios), merged.id),
          );
          return { result: merged, changes: [{ _tag: "SplitsUpserted", splits: [merged] }] };
        }),
      ),

    dissolveSplit: (splitId) =>
      effect(() =>
        mutate(() => {
          const existing = selectSplit(splitId);
          if (existing === undefined)
            throw new SlpBrowserNotFound({ entity: "split", id: splitId });
          sqlite("split.delete", () => db.prepare("DELETE FROM splits WHERE id = ?").run(splitId));
          return {
            result: undefined as void,
            changes: [{ _tag: "SplitsRemoved", splitIds: [splitId] }],
          };
        }),
      ),

    getSplit: (splitId) =>
      effect(() => {
        const row = selectSplit(splitId);
        if (row === undefined) throw new SlpBrowserNotFound({ entity: "split", id: splitId });
        return rowSplit(row);
      }),
    listSplits: () =>
      effect(() =>
        sqlite("split.all", () =>
          (db.prepare("SELECT * FROM splits").all() as Row[]).map(rowSplit),
        ),
      ),
    splitIdsForItem: (itemId) =>
      effect(() =>
        sqlite("split.forItem", () =>
          (db.prepare("SELECT * FROM splits").all() as Row[])
            .filter((row) => (parseJson(row.paneItemIds as string) as string[]).includes(itemId))
            .map((row) => row.id as SplitId),
        ),
      ),
    stripItemFromSplits: (itemId) =>
      effectVoid(() =>
        mutate(() => {
          const changes: BrowserStoreChange[] = [];
          const rows = sqlite("split.all", () => db.prepare("SELECT * FROM splits").all() as Row[]);
          for (const row of rows) {
            const paneIds = parseJson(row.paneItemIds as string) as string[];
            if (!paneIds.includes(itemId)) continue;
            const next = paneIds.filter((paneId) => paneId !== itemId);
            if (next.length < 2) {
              sqlite("split.delete", () =>
                db.prepare("DELETE FROM splits WHERE id = ?").run(row.id as string),
              );
              changes.push({ _tag: "SplitsRemoved", splitIds: [row.id as SplitId] });
            } else {
              const ratios = parseJson(row.ratios as string) as number[];
              const kept =
                row.layout === "grid" ? ratios.slice(0, 2) : ratios.slice(0, next.length);
              const sum = kept.reduce((total, ratio) => total + ratio, 0);
              const normalized = kept.map((ratio) => ratio / sum);
              const updated = decodeSplit({
                id: row.id,
                spaceId: row.spaceId,
                layout: row.layout,
                paneItemIds: next,
                ratios: normalized,
              });
              sqlite("split.update", () =>
                db
                  .prepare("UPDATE splits SET paneItemIds = ?, ratios = ? WHERE id = ?")
                  .run(asJson(next), asJson(normalized), row.id as string),
              );
              changes.push({ _tag: "SplitsUpserted", splits: [updated] });
            }
          }
          return { result: undefined, changes };
        }),
      ),

    upsertWindowRow: (state) =>
      effectVoid(() =>
        mutate(() => {
          sqlite("window.upsert", () =>
            db
              .prepare(
                `INSERT INTO windows (id, kind, bounds, maximized, activeSpaceId, activeItemId, sidebarWidth,
                   sidebarCollapsed, panelOpen, panelWidth, panelThread)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, bounds = excluded.bounds,
                     maximized = excluded.maximized, activeSpaceId = excluded.activeSpaceId,
                     activeItemId = excluded.activeItemId, sidebarWidth = excluded.sidebarWidth,
                     sidebarCollapsed = excluded.sidebarCollapsed, panelOpen = excluded.panelOpen,
                     panelWidth = excluded.panelWidth, panelThread = excluded.panelThread`,
              )
              .run(
                state.id,
                state.kind,
                state.bounds === null ? null : asJson(state.bounds),
                state.maximized ? 1 : 0,
                state.activeSpaceId,
                state.activeItemId,
                state.sidebarWidth,
                state.sidebarCollapsed ? 1 : 0,
                state.panelOpen ? 1 : 0,
                state.panelWidth,
                state.panelThread === null ? null : asJson(state.panelThread),
              ),
          );
          const [repaired] = repairWindowSelections(new Map(), state.id);
          return {
            result: undefined,
            changes: [{ _tag: "WindowsUpserted", windows: [repaired ?? state] }],
          };
        }),
      ),

    patchWindowRow: (windowId, patch) =>
      effect(() =>
        mutate(() => {
          const row = selectWindow(windowId);
          if (row === undefined) throw new SlpBrowserNotFound({ entity: "window", id: windowId });
          const merged = decodeWindow({
            ...rowWindow(row),
            ...patch,
          });
          sqlite("window.patch", () =>
            db
              .prepare(
                `UPDATE windows SET bounds = ?, maximized = ?, activeSpaceId = ?, activeItemId = ?,
                   sidebarWidth = ?, sidebarCollapsed = ?, panelOpen = ?, panelWidth = ?, panelThread = ?
                   WHERE id = ?`,
              )
              .run(
                merged.bounds === null ? null : asJson(merged.bounds),
                merged.maximized ? 1 : 0,
                merged.activeSpaceId,
                merged.activeItemId,
                merged.sidebarWidth,
                merged.sidebarCollapsed ? 1 : 0,
                merged.panelOpen ? 1 : 0,
                merged.panelWidth,
                merged.panelThread === null ? null : asJson(merged.panelThread),
                windowId,
              ),
          );
          const [repaired] = repairWindowSelections(new Map(), windowId);
          const final = repaired ?? merged;
          return { result: final, changes: [{ _tag: "WindowsUpserted", windows: [final] }] };
        }),
      ),

    removeWindowRow: (windowId) =>
      effectVoid(() =>
        mutate(() => {
          sqlite("window.delete", () =>
            db.prepare("DELETE FROM windows WHERE id = ?").run(windowId),
          );
          return {
            result: undefined,
            changes: [{ _tag: "WindowsRemoved", windowIds: [windowId] }],
          };
        }),
      ),

    getWindowRow: (windowId) =>
      effect(() => {
        const row = selectWindow(windowId);
        if (row === undefined) throw new SlpBrowserNotFound({ entity: "window", id: windowId });
        return rowWindow(row);
      }),
    listWindowRows: () =>
      effect(() =>
        sqlite("window.all", () =>
          (db.prepare("SELECT * FROM windows").all() as Row[]).map(rowWindow),
        ),
      ),

    applyLive: (live) =>
      effectVoid(() =>
        mutate(() => {
          liveMap.set(live.itemId, live);
          return { result: undefined, changes: [{ _tag: "LiveUpserted", live: [live] }] };
        }),
      ),
    liveStates: () => effect(() => [...liveMap.values()]),

    saveSleepState: (itemId, state) =>
      effectVoid(() =>
        mutate(() => {
          const row = selectItem(itemId);
          if (row === undefined) return { result: undefined, changes: [] };
          sqlite("item.sleepState", () =>
            db
              .prepare("UPDATE items SET sleepState = ? WHERE id = ?")
              .run(state === null ? null : asJson(state), itemId),
          );
          return { result: undefined, changes: [] };
        }),
      ),
    getSleepState: (itemId) =>
      effect(() => {
        const row = requireItem(itemId, true);
        const raw = row.sleepState as string | null;
        if (raw === null || raw === undefined) return null;
        return decodeSleepState(parseJson(raw));
      }),

    recordVisit: (input) =>
      effect(() =>
        mutate(() => {
          const visitedAt = input.visitedAt ?? nowIso();
          const historyId = sqlite("history.insert", () =>
            Number(
              db
                .prepare(
                  "INSERT INTO history (url, title, visitedAt, transition) VALUES (?, ?, ?, ?)",
                )
                .run(input.url, input.title, visitedAt, input.transition).lastInsertRowid,
            ),
          );
          const text = readableHistoryText(input.text ?? "");
          if (text !== "") {
            sqlite("history.text", () =>
              db
                .prepare(
                  `INSERT INTO history_text (historyId, text, capturedAt) VALUES (?, ?, ?)
                   ON CONFLICT(historyId) DO UPDATE SET text = excluded.text`,
                )
                .run(historyId, text, visitedAt),
            );
          }
          return { result: historyId, changes: [] };
        }),
      ),

    searchHistory: (input) =>
      effect(() => {
        const limit = input.limit ?? 50;
        const rows = (() => {
          const match = ftsQueryFor(input.query);
          if (match.length === 0) {
            return sqlite(
              "history.recent",
              () =>
                db
                  .prepare(
                    `SELECT url, title, MAX(visitedAt) AS lastVisitedAt, COUNT(*) AS visitCount,
                          SUM(CASE WHEN transition = 'typed' THEN 1 ELSE 0 END) AS typedCount
                     FROM history GROUP BY url ORDER BY lastVisitedAt DESC LIMIT ?`,
                  )
                  .all(limit) as Row[],
            );
          }
          return sqlite(
            "history.fts",
            () =>
              db
                .prepare(
                  `SELECT history.url, history.title, MAX(history.visitedAt) AS lastVisitedAt,
                        COUNT(*) AS visitCount,
                        SUM(CASE WHEN history.transition = 'typed' THEN 1 ELSE 0 END) AS typedCount
                   FROM history
                   WHERE history.id IN (
                     SELECT rowid FROM history_fts WHERE history_fts MATCH ?
                     UNION
                     SELECT rowid FROM history_text_fts WHERE history_text_fts MATCH ?
                   )
                   GROUP BY history.url ORDER BY lastVisitedAt DESC LIMIT ?`,
                )
                .all(match, match, limit) as Row[],
          );
        })();
        return {
          matches: rows.map((row) => ({
            url: row.url as string,
            title: (row.title as string) ?? "",
            lastVisitedAt: row.lastVisitedAt as string,
            visitCount: Number(row.visitCount),
            typedCount: Number(row.typedCount),
          })),
        };
      }),

    searchHistoryTimed: (input) =>
      effect(() => {
        const limit = input.limit ?? 50;
        const match = ftsQueryFor(input.query);
        const stmt =
          match.length === 0
            ? db.prepare(
                `SELECT url, title, MAX(visitedAt) AS lastVisitedAt, COUNT(*) AS visitCount,
                        SUM(CASE WHEN transition = 'typed' THEN 1 ELSE 0 END) AS typedCount
                   FROM history GROUP BY url ORDER BY lastVisitedAt DESC LIMIT ?`,
              )
            : db.prepare(
                `SELECT history.url, history.title, MAX(history.visitedAt) AS lastVisitedAt,
                        COUNT(*) AS visitCount,
                        SUM(CASE WHEN history.transition = 'typed' THEN 1 ELSE 0 END) AS typedCount
                   FROM history
                   WHERE history.id IN (
                     SELECT rowid FROM history_fts WHERE history_fts MATCH ?
                     UNION
                     SELECT rowid FROM history_text_fts WHERE history_text_fts MATCH ?
                   )
                   GROUP BY history.url ORDER BY lastVisitedAt DESC LIMIT ?`,
              );
        let best = Number.POSITIVE_INFINITY;
        let rows: Row[] = [];
        for (let i = 0; i < 5; i += 1) {
          const start = performance.now();
          rows = (match.length === 0 ? stmt.all(limit) : stmt.all(match, match, limit)) as Row[];
          best = Math.min(best, performance.now() - start);
        }
        return {
          matches: rows.map((row) => ({
            url: row.url as string,
            title: (row.title as string) ?? "",
            lastVisitedAt: row.lastVisitedAt as string,
            visitCount: Number(row.visitCount),
            typedCount: Number(row.typedCount),
          })),
          elapsedMs: best,
        };
      }),

    clearHistory: (input) =>
      effectVoid(() =>
        mutate(() => {
          sqlite("history.clear", () => {
            if (input.url !== undefined && input.since !== undefined) {
              db.prepare("DELETE FROM history WHERE url = ? AND visitedAt >= ?").run(
                input.url,
                input.since,
              );
            } else if (input.url !== undefined) {
              db.prepare("DELETE FROM history WHERE url = ?").run(input.url);
            } else if (input.since !== undefined) {
              db.prepare("DELETE FROM history WHERE visitedAt >= ?").run(input.since);
            } else {
              db.exec("DELETE FROM history");
            }
          });
          return { result: undefined, changes: [] };
        }),
      ),

    upsertCredential: (input) =>
      effect(() =>
        mutate(() => {
          const existing = sqlite(
            "credential.find",
            () =>
              db
                .prepare("SELECT * FROM credentials WHERE origin = ? AND username = ?")
                .get(input.origin, input.username) as Row | undefined,
          );
          const id = (existing?.id as string | undefined) ?? newId("cred");
          sqlite("credential.upsert", () =>
            db
              .prepare(
                `INSERT INTO credentials (id, origin, username, secret, source, createdAt, lastUsedAt)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(origin, username) DO UPDATE SET secret = excluded.secret, source = excluded.source`,
              )
              .run(id, input.origin, input.username, input.secret, input.source, nowIso(), null),
          );
          const row = sqlite(
            "credential.get",
            () => db.prepare("SELECT * FROM credentials WHERE id = ?").get(id) as Row,
          );
          return { result: rowCredential(row), changes: [] };
        }),
      ),

    listCredentials: (origin) =>
      effect(() => {
        const rows = sqlite(
          "credential.list",
          () =>
            (origin === undefined
              ? db.prepare("SELECT * FROM credentials ORDER BY origin, username").all()
              : db
                  .prepare("SELECT * FROM credentials WHERE origin = ? ORDER BY username")
                  .all(origin)) as Row[],
        );
        return rows.map(rowCredential);
      }),

    getCredentialSecret: (credentialId) =>
      effect(() => {
        const row = sqlite(
          "credential.get",
          () =>
            db.prepare("SELECT secret FROM credentials WHERE id = ?").get(credentialId) as
              | Row
              | undefined,
        );
        if (row === undefined)
          throw new SlpBrowserNotFound({ entity: "credential", id: credentialId });
        const secret = row.secret;
        return secret instanceof Uint8Array
          ? secret
          : new Uint8Array(secret as unknown as ArrayBuffer);
      }),

    touchCredentialUsed: (credentialId) =>
      effectVoid(() =>
        mutate(() => {
          sqlite("credential.used", () =>
            db
              .prepare("UPDATE credentials SET lastUsedAt = ? WHERE id = ?")
              .run(nowIso(), credentialId),
          );
          return { result: undefined, changes: [] };
        }),
      ),

    credentialExistsFor: (origin, username) =>
      sqlite(
        "credential.exists",
        () =>
          db
            .prepare("SELECT 1 AS x FROM credentials WHERE origin = ? AND username = ?")
            .get(origin, username) !== undefined,
      ),

    listNeverSaveOrigins: () =>
      effect(() =>
        sqlite("credential.never", () =>
          (db.prepare("SELECT origin FROM credential_never_save").all() as Row[]).map(
            (row) => row.origin as string,
          ),
        ),
      ),
    addNeverSaveOrigin: (origin) =>
      effectVoid(() =>
        mutate(() => {
          sqlite("credential.neverAdd", () =>
            db
              .prepare(
                "INSERT INTO credential_never_save (origin, createdAt) VALUES (?, ?) ON CONFLICT(origin) DO NOTHING",
              )
              .run(origin, nowIso()),
          );
          return { result: undefined, changes: [] };
        }),
      ),
    deleteCredential: (credentialId) =>
      effectVoid(() =>
        mutate(() => {
          sqlite("credential.delete", () =>
            db.prepare("DELETE FROM credentials WHERE id = ?").run(credentialId),
          );
          return { result: undefined, changes: [] };
        }),
      ),

    appendAudit: (entry) =>
      effectVoid(() =>
        mutate(() => {
          sqlite("audit.insert", () => {
            db.prepare(
              `INSERT INTO agent_audit (at, operation, toolName, result, reason, principalLabel,
                   environmentId, threadId, clientId, itemId, origin)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            ).run(
              entry.at,
              entry.operation,
              entry.toolName,
              entry.result,
              entry.reason,
              entry.principalLabel,
              entry.environmentId,
              entry.threadId,
              entry.clientId,
              entry.itemId,
              entry.origin,
            );
            db.prepare(
              "DELETE FROM agent_audit WHERE id <= (SELECT MAX(id) FROM agent_audit) - ?",
            ).run(AUDIT_KEEP_ROWS);
          });
          return { result: undefined, changes: [] };
        }),
      ),

    listAudit: (input) =>
      effect(() => {
        const limit = input.limit ?? 100;
        const rows = sqlite(
          "audit.list",
          () =>
            (input.beforeId === undefined
              ? db.prepare("SELECT * FROM agent_audit ORDER BY id DESC LIMIT ?").all(limit)
              : db
                  .prepare("SELECT * FROM agent_audit WHERE id < ? ORDER BY id DESC LIMIT ?")
                  .all(input.beforeId, limit)) as Row[],
        );
        return { entries: rows.map(rowAudit) };
      }),
    clearAudit: () =>
      effectVoid(() =>
        mutate(() => {
          sqlite("audit.clear", () => db.exec("DELETE FROM agent_audit"));
          return { result: undefined, changes: [] };
        }),
      ),

    pushClosedItem: (spaceId, snapshot) =>
      effectVoid(() =>
        mutate(() => {
          if (isGhostOrQuarantinedClosedSnapshot(snapshot)) {
            return { result: undefined, changes: [] };
          }
          sqlite("closed.push", () => {
            db.prepare(
              "INSERT INTO closed_items (spaceId, snapshot, closedAt) VALUES (?, ?, ?)",
            ).run(spaceId, asJson(snapshot), nowIso());
            const stale = db
              .prepare(
                "SELECT id FROM closed_items WHERE spaceId = ? AND quarantined = 0 ORDER BY id DESC LIMIT -1 OFFSET ?",
              )
              .all(spaceId, CLOSED_ITEMS_PER_SPACE) as Row[];
            for (const staleRow of stale) {
              db.prepare("DELETE FROM closed_items WHERE id = ?").run(staleRow.id as number);
            }
          });
          return { result: undefined, changes: [] };
        }),
      ),
    popClosedItem: (spaceId) =>
      effect(() =>
        mutate(() => {
          while (true) {
            const row = sqlite(
              "closed.pop",
              () =>
                db
                  .prepare(
                    "SELECT * FROM closed_items WHERE spaceId = ? AND quarantined = 0 ORDER BY id DESC LIMIT 1",
                  )
                  .get(spaceId) as Row | undefined,
            );
            if (row === undefined) return { result: null, changes: [] };
            const parsed = parseJson<ClosedItemSnapshot>(row.snapshot as string);
            if (parsed === null || isDurableGhostClosedSnapshot(parsed)) {
              sqlite("closed.delete.ghost", () =>
                db.prepare("DELETE FROM closed_items WHERE id = ?").run(row.id as number),
              );
              continue;
            }
            if (isGhostOrQuarantinedClosedSnapshot(parsed)) {
              sqlite("closed.quarantine", () =>
                db
                  .prepare("UPDATE closed_items SET quarantined = 1 WHERE id = ?")
                  .run(row.id as number),
              );
              continue;
            }
            sqlite("closed.delete", () =>
              db.prepare("DELETE FROM closed_items WHERE id = ?").run(row.id as number),
            );
            return { result: parsed, changes: [] };
          }
        }),
      ),

    getSettings: () =>
      effect(() => {
        const raw = metaGet("settings");
        if (raw === null) return DEFAULT_BROWSER_SETTINGS;
        return decodeSettings({
          ...DEFAULT_BROWSER_SETTINGS,
          ...parseJson<Record<string, unknown>>(raw),
        });
      }),
    setSettings: (settings) =>
      effect(() =>
        mutate(() => {
          metaSet("settings", asJson(settings));
          return { result: settings, changes: [] };
        }),
      ),
    getAgentContextSettings: () =>
      effect(() => {
        const raw = metaGet("agentContext");
        if (raw === null) return DEFAULT_AGENT_CONTEXT_SETTINGS;
        return decodeAgentContext(parseJson(raw));
      }),
    setAgentContextSettings: (settings) =>
      effect(() =>
        mutate(() => {
          metaSet("agentContext", asJson(settings));
          return { result: settings, changes: [] };
        }),
      ),

    archiveSweep: (now) =>
      effect(() =>
        mutate(() => {
          const at = now ?? nowIso();
          const nowMs = Date.parse(at);
          const rows = sqlite(
            "archive.sweep",
            () =>
              db
                .prepare(
                  `SELECT items.id, COALESCE(items.lastShownAt, items.createdAt) AS ref,
                        spaces.archiveAfterMs AS after
                   FROM items JOIN spaces ON spaces.id = items.spaceId
                   WHERE items.archivedAt IS NULL AND items.kind = 'today'`,
                )
                .all() as Row[],
          );
          const ids: BrowserItemId[] = [];
          for (const row of rows) {
            if (Date.parse(row.ref as string) + Number(row.after) <= nowMs) {
              ids.push(row.id as BrowserItemId);
            }
          }
          if (ids.length === 0) return { result: [] as BrowserItemId[], changes: [] };
          const anchors = windowAnchors();
          const stmt = db.prepare("UPDATE items SET archivedAt = ? WHERE id = ?");
          for (const itemId of ids) {
            sqlite("archive.mark", () => stmt.run(at, itemId));
          }
          const tombstones = ids
            .filter((itemId) => liveMap.has(itemId))
            .map((itemId) => {
              liveMap.delete(itemId);
              return {
                itemId,
                tabId: null,
                windowId: null,
                loading: false,
                audible: false,
                muted: false,
                canGoBack: false,
                canGoForward: false,
              } satisfies BrowserItemLiveState;
            });
          const changes: BrowserStoreChange[] = [{ _tag: "ItemsRemoved", itemIds: ids }];
          if (tombstones.length > 0) changes.push({ _tag: "LiveUpserted", live: tombstones });
          const repairedWindows = repairWindowSelections(anchors);
          if (repairedWindows.length > 0)
            changes.push({ _tag: "WindowsUpserted", windows: repairedWindows });
          return { result: ids, changes };
        }),
      ),

    flush: () =>
      Effect.suspend(() => {
        try {
          flushNow();
          return Effect.void;
        } catch (cause) {
          return Effect.fail(
            new SlpBrowserStoreError({ operation: "flush", message: String(cause), cause }),
          );
        }
      }),

    mutateImport: (fn) => effect(() => mutate(() => ({ result: fn(), changes: [] }))),
  };

  // Purge only rows with durable ephemeral Ghost provenance (`ghostPartition IS NOT NULL`) so
  // ordinary user tabs (even if titled "Ghost Tab") are never deleted on startup.
  sqlite("ghost.purge.load", () => {
    db.prepare(`DELETE FROM items WHERE ghostPartition IS NOT NULL`).run();
  });

  const danglingAtLoad = sqlite(
    "window.dangling.load",
    () =>
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM windows WHERE activeItemId IS NOT NULL
           AND activeItemId NOT IN (SELECT id FROM items WHERE archivedAt IS NULL AND ghostQuarantined = 0)`,
        )
        .get() as Row,
  );
  if (Number(danglingAtLoad.n) > 0) {
    mutate(() => {
      const repaired = repairWindowSelections(new Map());
      return {
        result: undefined,
        changes: repaired.length > 0 ? [{ _tag: "WindowsUpserted", windows: repaired }] : [],
      };
    });
  }

  return { service, connection: db as SlpBrowserConnection };
});

const makeFromUserData = Effect.gen(function* () {
  const appIdentity = yield* DesktopAppIdentity.DesktopAppIdentity;
  const userDataPath = yield* appIdentity.resolveUserDataPath;
  const path = yield* Path.Path;
  // Compatibility note: `slp-browser/browser.sqlite` is retained under Wheelhouse's userData path
  // so existing local profiles upgrade in place without losing tabs, spaces, or history.
  const { service, connection } = yield* makeStore({
    filePath: path.join(userDataPath, "slp-browser", "browser.sqlite"),
  });
  return Context.make(SlpBrowserStore, service).pipe(
    Context.add(SlpBrowserDatabase, { connection }),
  );
});

export const layer = Layer.effectContext(makeFromUserData);

/**
 * Test seam: open a store on an explicit path or injected in-memory database with immediate
 * flush semantics. Provide `NodeServices.layer` for FileSystem/Path.
 */
export const openForTest = (options: {
  readonly filePath?: string;
  readonly database?: NodeSqlite.DatabaseSync;
}) => makeStore({ ...options, eagerFlush: true }).pipe(Effect.map(({ service }) => service));

/** Test seam: the store and its shared connection, as the desktop layer provides them. */
export const openWithConnectionForTest = (options: {
  readonly filePath?: string;
  readonly database?: NodeSqlite.DatabaseSync;
  readonly eagerFlush?: boolean;
}) => makeStore(options);
