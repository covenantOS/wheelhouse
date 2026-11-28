/**
 * Read anything for documents: PDF, XLSX, CSV, DOCX, text and
 * images become a `ReadResult`. Every text result passes the sensitive-value redaction before a
 * model can see it: card numbers, SSNs, tokens and the values a run used are masked.
 */
import type { ReadResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import {
  redactSensitiveJson,
  redactSensitiveText,
  sharedSecretRegistry,
} from "../secrets/redact.ts";
import { parseDelimited, sniffDelimiter } from "./csv.ts";
import { baseName, extName } from "./names.ts";
import { extractPdfText } from "./pdf.ts";
import { MAX_SHEET_ROWS, readDocx, readXlsx } from "./xlsx.ts";

export const MAX_READ_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_CHARS = 1_000_000;

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".json",
  ".html",
  ".htm",
  ".xml",
  ".log",
  ".yml",
  ".yaml",
  ".ics",
  ".eml",
  ".svg",
  ".rtf",
  ".tsv",
]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".bmp"]);
const MEDIA_EXTENSIONS = new Set([
  ".mp3",
  ".mp4",
  ".mov",
  ".wav",
  ".m4a",
  ".webm",
  ".mkv",
  ".aac",
  ".ogg",
]);

export class DocumentReadError extends Schema.TaggedError<DocumentReadError>()(
  "DocumentReadError",
  {
    code: Schema.Literals(["too-large", "unsupported", "corrupt", "media"]),
    message: Schema.String,
  },
) {}

export const isDocumentReadError = Schema.is(DocumentReadError);

const tableFromRows = (
  name: string,
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null>>,
): ReadResult => {
  const [head = [], ...rest] = rows;
  return {
    _tag: "Table",
    sheets: [
      {
        name,
        headers: head.map((cell) => (cell === null ? "" : String(cell))),
        rows: rest.slice(0, MAX_SHEET_ROWS) as never,
      },
    ],
  };
};

const redactResult = (result: ReadResult): ReadResult => {
  if (result._tag === "Text") {
    return { ...result, text: redactSensitiveText(result.text, sharedSecretRegistry) };
  }
  if (result._tag === "Table") {
    return redactSensitiveJson(result, sharedSecretRegistry);
  }
  return result;
};

export const readDocumentBuffer = async (name: string, data: Buffer): Promise<ReadResult> => {
  const ext = extName(name).toLowerCase();
  if (data.length > MAX_READ_BYTES)
    throw new DocumentReadError({ code: "too-large", message: "That file is over 50 MB." });
  try {
    if (ext === ".pdf") {
      const pdf = await extractPdfText(data);
      return redactResult({ _tag: "Text", text: pdf.text, pages: pdf.pages });
    }
    if (ext === ".xlsx" || ext === ".xlsm") {
      return redactResult({ _tag: "Table", sheets: readXlsx(data) as never });
    }
    if (ext === ".docx") return redactResult({ _tag: "Text", text: readDocx(data), pages: null });
    if (ext === ".csv" || ext === ".tsv") {
      const text = data.toString("utf8");
      return redactResult(
        tableFromRows(baseName(name, ext), parseDelimited(text, sniffDelimiter(text, name))),
      );
    }
    if (TEXT_EXTENSIONS.has(ext) || ext === "") {
      return redactResult({
        _tag: "Text",
        text: data.toString("utf8").slice(0, MAX_TEXT_CHARS),
        pages: null,
      });
    }
  } catch (error) {
    if (isDocumentReadError(error)) throw error;
    throw new DocumentReadError({ code: "corrupt", message: `Could not read ${baseName(name)}.` });
  }
  if (IMAGE_EXTENSIONS.has(ext))
    throw new DocumentReadError({ code: "unsupported", message: "Images are returned by path." });
  if (MEDIA_EXTENSIONS.has(ext)) {
    throw new DocumentReadError({
      code: "media",
      message: "Audio and video go through the transcription queue, which is not connected yet.",
    });
  }
  throw new DocumentReadError({
    code: "unsupported",
    message: `No reader for ${ext || "this file type"}.`,
  });
};

export const readDocumentFile = Effect.fn("files.readDocumentFile")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const ext = extName(path).toLowerCase();
  const info = yield* fs.stat(path);
  if (IMAGE_EXTENSIONS.has(ext)) return { _tag: "Image", path } satisfies ReadResult;
  if (info.size > BigInt(MAX_READ_BYTES)) {
    return yield* new DocumentReadError({ code: "too-large", message: "That file is over 50 MB." });
  }
  const data = yield* fs.readFile(path);
  return yield* Effect.tryPromise({
    try: () => readDocumentBuffer(path, Buffer.from(data)),
    catch: (cause) =>
      isDocumentReadError(cause)
        ? cause
        : new DocumentReadError({ code: "corrupt", message: `Could not read ${baseName(path)}.` }),
  });
});
