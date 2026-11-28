import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type {
  BrowserItemId,
  BrowserProfileId,
  CreateItemInput,
  CreateSpaceInput,
  CreateSplitInput,
  SlpBrowserInvokeMethods,
  SpaceId,
} from "@t3tools/contracts";

import type { ArcHistoryRow } from "./arcHistory.ts";

export interface ArcCredentialInput {
  readonly origin: string;
  readonly username: string;
  readonly password: string;
  readonly source: "arc-import" | "csv-import";
  readonly createdAt: number | null;
  readonly lastUsedAt: number | null;
}

export class ArcImportTargetError extends Schema.TaggedError<ArcImportTargetError>()(
  "ArcImportTargetError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `The browser store refused ${this.operation} during the Arc import.`;
  }
}

/**
 * What the Arc import needs from the browser store. The store lives in the desktop main process
 * and is owned by the store lane; this port is the only thing the import knows about it, so the
 * import can be tested against a fake and the store can change shape without touching the parser.
 */
export interface ArcImportTarget {
  readonly countSpaces: Effect.Effect<number, ArcImportTargetError>;
  /** Creates a persistent T3 browser profile for an Arc profile, or returns the existing one. */
  readonly ensureProfile: (name: string) => Effect.Effect<BrowserProfileId, ArcImportTargetError>;
  readonly createSpace: (input: CreateSpaceInput) => Effect.Effect<SpaceId, ArcImportTargetError>;
  readonly createItem: (
    input: CreateItemInput,
  ) => Effect.Effect<BrowserItemId, ArcImportTargetError>;
  readonly createSplit: (input: CreateSplitInput) => Effect.Effect<void, ArcImportTargetError>;
  readonly archiveItems: (
    itemIds: ReadonlyArray<BrowserItemId>,
  ) => Effect.Effect<void, ArcImportTargetError>;
  readonly addHistory: (
    rows: ReadonlyArray<ArcHistoryRow>,
  ) => Effect.Effect<void, ArcImportTargetError>;
  /** Returns how many rows were stored; duplicates on origin and username are skipped. */
  readonly addCredentials: (
    rows: ReadonlyArray<ArcCredentialInput>,
  ) => Effect.Effect<number, ArcImportTargetError>;
  readonly addNeverSaveOrigins: (
    origins: ReadonlyArray<string>,
  ) => Effect.Effect<void, ArcImportTargetError>;
}

/** The parts of the port the renderer bridge does not carry yet. */
export type ArcImportTargetExtras = Pick<
  ArcImportTarget,
  "countSpaces" | "ensureProfile" | "addHistory" | "addCredentials" | "addNeverSaveOrigins"
>;

const attempt = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new ArcImportTargetError({ operation, cause }),
  });

/**
 * Adapts the renderer bridge's invoke methods to the port. Spaces, items, splits and archiving
 * already have channels; profiles, history and credentials do not, so the store lane passes them
 * in `extras` until the contract grows them.
 */
/** @public */
export const makeBridgeTarget = (
  invoke: SlpBrowserInvokeMethods,
  extras: ArcImportTargetExtras,
): ArcImportTarget => ({
  countSpaces: extras.countSpaces,
  ensureProfile: extras.ensureProfile,
  addHistory: extras.addHistory,
  addCredentials: extras.addCredentials,
  addNeverSaveOrigins: extras.addNeverSaveOrigins,
  createSpace: (input) =>
    attempt("createSpace", () => invoke.createSpace(input)).pipe(Effect.map((space) => space.id)),
  createItem: (input) =>
    attempt("createItem", () => invoke.createItem(input)).pipe(Effect.map((item) => item.id)),
  createSplit: (input) =>
    attempt("createSplit", () => invoke.createSplit(input)).pipe(Effect.asVoid),
  archiveItems: (itemIds) =>
    attempt("archiveItems", () => invoke.archiveItems({ itemIds })).pipe(Effect.asVoid),
});
