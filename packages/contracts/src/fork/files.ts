/**
 * Files without dialogs, smart downloads and document reading. Downloads land in
 * `<root>\<Client or Personal>\<Project or General>\<Kind>\<yyyy-mm-dd> <name>`.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { PreviewTabId } from "../preview.ts";
import { ClientSlug, DownloadRuleId, JsonValue } from "./agentIds.ts";
import { defineArea } from "./areas.ts";
import { BrowserOrigin, BrowserUrl } from "./browser.ts";

/** @public */
export const FILE_KINDS = [
  "Invoices",
  "Reports",
  "Exports",
  "Contracts",
  "Images",
  "Media",
  "Installers",
  "Other",
] as const;
export const FileKind = Schema.Literals(FILE_KINDS);
export type FileKind = typeof FileKind.Type;

/**
 * Compatibility note: default folder name retained so existing local Wheelhouse download trees
 * stay intact across upgrades; users can override via `SLP_FILES_ROOT`.
 * @public
 */
export const DEFAULT_FILES_ROOT_NAME = "SLP Files";
/** @public */
export const PERSONAL_CLIENT_FOLDER = "Personal";
/** @public */
export const GENERAL_PROJECT_FOLDER = "General";

const FolderName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(120),
  Schema.isPattern(/^[^<>:"/\\|?*\x00-\x1f]+$/),
);

export const DownloadIntent = Schema.Struct({
  client: Schema.NullOr(ClientSlug),
  project: Schema.NullOr(FolderName),
  kind: Schema.NullOr(FileKind),
});
export type DownloadIntent = typeof DownloadIntent.Type;

export const DownloadPlacementReason = Schema.Literals([
  "intent",
  "rule",
  "origin-client",
  "flow-task",
  "mime",
  "default",
]);
export type DownloadPlacementReason = typeof DownloadPlacementReason.Type;

export const DownloadPlacement = Schema.Struct({
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
  client: Schema.NullOr(ClientSlug),
  project: Schema.NullOr(FolderName),
  kind: FileKind,
  reason: DownloadPlacementReason,
  origin: Schema.NullOr(BrowserOrigin),
  placedAt: IsoDateTime,
});
export type DownloadPlacement = typeof DownloadPlacement.Type;

/** Stored in the desktop `download_rules` table; a "Move" in the toast teaches one. */
export const DownloadRule = Schema.Struct({
  id: DownloadRuleId,
  origin: Schema.NullOr(BrowserOrigin),
  namePattern: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  mime: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  client: Schema.NullOr(ClientSlug),
  project: Schema.NullOr(FolderName),
  kind: FileKind,
  createdAt: IsoDateTime,
});
export type DownloadRule = typeof DownloadRule.Type;

/** Picks the folder kind from MIME and file name when nothing better is known. */
export function fileKindFromName(name: string, mime: string | null): FileKind {
  const lower = name.toLowerCase();
  if (/invoice|receipt|bill/.test(lower)) return "Invoices";
  if (/contract|agreement|proposal/.test(lower)) return "Contracts";
  if (/report/.test(lower)) return "Reports";
  if (/\.(csv|xlsx?|json|tsv)$/.test(lower)) return "Exports";
  if (/\.(exe|msi|dmg|pkg|deb|appimage|zip)$/.test(lower)) return "Installers";
  if (mime?.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|heic)$/.test(lower)) return "Images";
  if (
    mime?.startsWith("audio/") ||
    mime?.startsWith("video/") ||
    /\.(mp3|mp4|mov|wav|m4a|webm)$/.test(lower)
  )
    return "Media";
  return "Other";
}

export const FilesSaveInput = Schema.Struct({
  url: BrowserUrl,
  intent: DownloadIntent,
  tabId: Schema.optional(PreviewTabId),
});
export type FilesSaveInput = typeof FilesSaveInput.Type;

export const FilesUploadInput = Schema.Struct({
  tabId: PreviewTabId,
  inputRef: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  paths: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(4_096))).check(
    Schema.isMinLength(1),
  ),
});
export type FilesUploadInput = typeof FilesUploadInput.Type;

export const ReadTarget = Schema.Union([
  Schema.TaggedStruct("Tab", { tabId: PreviewTabId }),
  Schema.TaggedStruct("Url", { url: BrowserUrl }),
  Schema.TaggedStruct("File", { path: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)) }),
  Schema.TaggedStruct("Drive", { fileId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)) }),
  Schema.TaggedStruct("Attachment", { id: TrimmedNonEmptyString.check(Schema.isMaxLength(256)) }),
]);
export type ReadTarget = typeof ReadTarget.Type;

export const TranscriptWord = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(256)),
  startMs: NonNegativeInt,
  endMs: NonNegativeInt,
});
export type TranscriptWord = typeof TranscriptWord.Type;

export const ReadResult = Schema.Union([
  Schema.TaggedStruct("Text", {
    text: Schema.String.check(Schema.isMaxLength(2_000_000)),
    pages: Schema.NullOr(NonNegativeInt),
  }),
  Schema.TaggedStruct("Table", {
    sheets: Schema.Array(
      Schema.Struct({
        name: Schema.String.check(Schema.isMaxLength(256)),
        headers: Schema.Array(Schema.String.check(Schema.isMaxLength(512))),
        rows: Schema.Array(Schema.Array(JsonValue)),
      }),
    ),
  }),
  Schema.TaggedStruct("Image", { path: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)) }),
  Schema.TaggedStruct("Transcript", {
    words: Schema.Array(TranscriptWord),
    engine: Schema.Literals(["pc-whisper", "lewis-faster-whisper"]),
  }),
  Schema.TaggedStruct("Queued", { jobId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)) }),
]);
export type ReadResult = typeof ReadResult.Type;

/** Where a filled form value came from, shown as a chip in the page overlay. */
export const FieldProvenance = Schema.Struct({
  fieldRef: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  source: Schema.Literals(["keystone", "flow", "vault", "prefs", "secret", "human"]),
  detail: Schema.String.check(Schema.isMaxLength(256)),
  updatedAt: Schema.NullOr(IsoDateTime),
  confidence: Schema.Finite,
});
export type FieldProvenance = typeof FieldProvenance.Type;

/** @public */
export const FILES_AREA = defineArea({
  area: "files",
  methods: {
    rules: { input: Schema.Void, output: Schema.Array(DownloadRule) },
    moveDownload: {
      input: Schema.Struct({ path: Schema.String, intent: DownloadIntent, teach: Schema.Boolean }),
      output: DownloadPlacement,
    },
    clients: {
      input: Schema.Void,
      output: Schema.Array(Schema.Struct({ slug: ClientSlug, name: Schema.String })),
    },
    reveal: { input: Schema.Struct({ path: Schema.String }), output: Schema.Void },
  },
  events: {
    downloadPlaced: DownloadPlacement,
  },
});
