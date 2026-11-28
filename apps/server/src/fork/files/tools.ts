/**
 * The Files and Read tools (`files_list`, `files_read`, `files_save`, `files_upload`,
 * `files_to_drive` and `read`). Local paths stay inside the allowed folders; every text result is
 * redacted before it reaches a model.
 */
import {
  DownloadPlacement,
  FILE_KINDS,
  FileKind,
  ReadResult,
  ReadTarget,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import { SecretFailure, secretDependencies, sharedTool } from "../secrets/tools.ts";
import { Files } from "./FilesService.ts";

const dependencies = [...secretDependencies, Files];
const PathText = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096));
const Slug = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120));

export const FilesListInput = Schema.Struct({
  area: Schema.optional(Schema.Literals(["slp", "downloads"])).annotate({
    description:
      "slp is the sorted Wheelhouse files folder (default); downloads is the raw Downloads folder.",
  }),
  client: Schema.optional(Slug),
  kind: Schema.optional(FileKind),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});

export const FilesListResult = Schema.Array(
  Schema.Struct({
    path: Schema.String,
    name: Schema.String,
    sizeBytes: Schema.Number,
    modifiedAt: Schema.String,
    client: Schema.NullOr(Schema.String),
    project: Schema.NullOr(Schema.String),
    kind: Schema.NullOr(Schema.String),
  }),
);

const FilesListTool = sharedTool(
  Tool.make("files_list", {
    description: `List files Wheelhouse sorted by client, project and kind (${FILE_KINDS.join(", ")}), newest first. Filter by client slug or kind.`,
    parameters: FilesListInput,
    success: FilesListResult,
    failure: SecretFailure,
    dependencies,
  })
    .annotate(Tool.Title, "List sorted files")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const FilesReadTool = sharedTool(
  Tool.make("files_read", {
    description:
      "Read a local file from the sorted files root, Downloads or a user-allowed folder: PDF text with pages, XLSX and CSV as typed tables, DOCX and text as text, images by path. Card numbers, SSNs and tokens in the content are masked.",
    parameters: Schema.Struct({ path: PathText }),
    success: ReadResult,
    failure: SecretFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Read a local file")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const FilesSaveTool = sharedTool(
  Tool.make("files_save", {
    description:
      "Download a URL through a tab you hold (so it uses that tab's login) and file it: your stated client, project and kind first, then saved placement rules, then the page's client and the file type. Returns where it landed. The user sees a toast with Move, and a Move teaches a rule.",
    parameters: Schema.Struct({
      tabId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
      url: Schema.String.check(Schema.isMaxLength(4_096)),
      client: Schema.optional(Slug),
      project: Schema.optional(Slug),
      kind: Schema.optional(FileKind),
    }),
    success: DownloadPlacement,
    failure: SecretFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Download and file a URL")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

const FilesUploadTool = sharedTool(
  Tool.make("files_upload", {
    description:
      "Put local files into a file input on a tab without the native picker. inputRef is an aria-ref from browser_snapshot for the <input type=file>. Paths must be inside the sorted files root, Downloads or a user-allowed folder; anything else is refused.",
    parameters: Schema.Struct({
      tabId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
      inputRef: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
      paths: Schema.Array(PathText).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
    }),
    success: Schema.Struct({ uploaded: Schema.Number }),
    failure: SecretFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Upload files into a page")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

const FilesToDriveTool = sharedTool(
  Tool.make("files_to_drive", {
    description:
      "Send a local file to Google Drive through Keystone (the client's folder when you pass folderId). Returns the Drive file id and size. The upload link never leaves the server.",
    parameters: Schema.Struct({
      path: PathText,
      client: Schema.optional(Slug),
      folderId: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
    }),
    success: Schema.Struct({
      driveFileId: Schema.NullOr(Schema.String),
      sizeBytes: Schema.Number,
    }),
    failure: SecretFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Send a file to Drive")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false),
);

const ReadTool = sharedTool(
  Tool.make("read", {
    description:
      "Read anything as text with structure: a tab (its visible text), a public https URL (PDF, spreadsheet, CSV, page), a local file, or a Drive file (by id). PDFs return text with page markers and say when a page is a scan; spreadsheets come back as typed tables. Sensitive values (card numbers, SSNs, tokens, codes you used) are masked in everything returned.",
    parameters: ReadTarget,
    success: ReadResult,
    failure: SecretFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Read anything")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

export const FilesToolkit = Toolkit.make(
  FilesListTool,
  FilesReadTool,
  FilesSaveTool,
  FilesUploadTool,
  FilesToDriveTool,
  ReadTool,
);
export type FilesToolkit = typeof FilesToolkit;
