/**
 * Files without dialogs: list managed files, read documents, save a URL
 * into the right client folder through the desktop sorter, upload into a file input without the
 * native picker, and send a file to a client's Drive folder through Keystone. Paths are confined
 * to the allowed roots.
 */
import type { DownloadPlacement, FileKind, ReadResult } from "@t3tools/contracts";
import { FILE_KINDS, PERSONAL_CLIENT_FOLDER, GENERAL_PROJECT_FOLDER } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  KeystoneGateway,
  layer as keystoneLayer,
  type KeystoneGatewayService,
} from "../secrets/keystone.ts";
import { layer as jobsLayer, SecretJobs, type SecretJobsService } from "../secrets/SecretJobs.ts";
import { isDocumentReadError, readDocumentBuffer, readDocumentFile } from "./documents.ts";
import { baseName, extName } from "./names.ts";
import { fetchPublicDocument, isUnsafeUrl } from "./urlRead.ts";
import { redactSensitiveText, sharedSecretRegistry } from "../secrets/redact.ts";
import {
  defaultRoots,
  isPathNotAllowed,
  resolveAllowed,
  type FilesRoots,
  type ListedFile,
} from "./roots.ts";

export class FilesFailure extends Schema.TaggedError<FilesFailure>()("FilesFailure", {
  code: Schema.Literals(["not-allowed", "unsupported", "too-large", "failed", "desktop-offline"]),
  message: Schema.String,
}) {}

const failure = (code: FilesFailure["code"], message: string) =>
  new FilesFailure({ code, message });
const isFilesFailure = Schema.is(FilesFailure);

export interface SaveUrlInput {
  readonly tabId: string;
  readonly url: string;
  readonly client: string | null;
  readonly project: string | null;
  readonly kind: FileKind | null;
}

export interface FilesService {
  readonly roots: FilesRoots;
  readonly list: (input: {
    readonly client?: string | undefined;
    readonly kind?: string | undefined;
    readonly limit?: number | undefined;
    readonly area?: "slp" | "downloads" | undefined;
  }) => Effect.Effect<ReadonlyArray<ListedFile>, FilesFailure>;
  readonly read: (path: string) => Effect.Effect<ReadResult, FilesFailure>;
  readonly readUrl: (url: string) => Effect.Effect<ReadResult, FilesFailure>;
  readonly readDrive: (fileId: string) => Effect.Effect<ReadResult, FilesFailure>;
  readonly allow: (path: string) => Effect.Effect<string, FilesFailure>;
  readonly save: (input: SaveUrlInput) => Effect.Effect<DownloadPlacement, FilesFailure>;
  readonly toDrive: (input: {
    readonly path: string;
    readonly client: string | null;
    readonly folderId?: string | undefined;
  }) => Effect.Effect<
    { readonly driveFileId: string | null; readonly sizeBytes: number },
    FilesFailure
  >;
}

export class Files extends Context.Service<Files, FilesService>()(
  "t3/fork/files/FilesService/Files",
) {}

const SAVE_TIMEOUT_MS = 90_000;
const MAX_LIST_ENTRIES = 5_000;
const DRIVE_CHUNK = 16 * 1024 * 1024;

const isKind = (value: string): value is FileKind =>
  (FILE_KINDS as ReadonlyArray<string>).includes(value);

/** `<root>/<Client|Personal>/<Project|General>/<Kind>/<yyyy-mm-dd> <name>`. */
export const describePath = (
  path: Path.Path,
  root: string,
  file: string,
): Pick<ListedFile, "client" | "project" | "kind"> => {
  const parts = path.relative(root, file).split(path.sep);
  if (parts.length < 4) return { client: null, project: null, kind: null };
  const [client, project, kind] = parts;
  return {
    client: client === PERSONAL_CLIENT_FOLDER ? null : (client ?? null),
    project: project === GENERAL_PROJECT_FOLDER ? null : (project ?? null),
    kind: kind !== undefined && isKind(kind) ? kind : null,
  };
};

const walk = Effect.fn("Files.walk")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  dir: string,
  budget: { left: number },
  out: string[],
): Effect.fn.Return<void> {
  const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed((): string[] => []));
  for (const name of names) {
    if (budget.left <= 0) return;
    if (name.startsWith(".")) continue;
    const full = path.join(dir, name);
    const info = yield* fs.stat(full).pipe(Effect.option);
    if (info._tag === "None") continue;
    if (info.value.type === "Directory") yield* walk(fs, path, full, budget, out);
    else if (info.value.type === "File") {
      out.push(full);
      budget.left -= 1;
    }
  }
});

const mimeFor = (name: string): string =>
  ({
    ".pdf": "application/pdf",
    ".csv": "text/csv",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".txt": "text/plain",
    ".zip": "application/zip",
  })[extName(name).toLowerCase()] ?? "application/octet-stream";

const readRange = Effect.fn("files.readRange")(function* (
  file: FileSystem.File,
  start: number,
  length: number,
) {
  const chunks: Uint8Array[] = [];
  let have = 0;
  while (have < length) {
    const part = yield* file.readAlloc(length - have, { position: BigInt(start + have) });
    if (part._tag === "None" || part.value.length === 0) break;
    chunks.push(part.value);
    have += part.value.length;
  }
  return Buffer.concat(chunks);
});

const uploadToDrive = Effect.fn("files.uploadToDrive")(function* (
  fs: FileSystem.FileSystem,
  uploadUrl: string,
  filePath: string,
  size: number,
  mime: string,
  fetcher: typeof fetch,
) {
  const file = yield* fs.open(filePath);
  let start = 0;
  do {
    const end = Math.min(start + DRIVE_CHUNK, size);
    const body = end > start ? yield* readRange(file, start, end - start) : Buffer.alloc(0);
    const response = yield* Effect.tryPromise({
      try: () =>
        fetcher(uploadUrl, {
          method: "PUT",
          headers: {
            "content-type": mime,
            "content-range": size === 0 ? "bytes */0" : `bytes ${start}-${end - 1}/${size}`,
          },
          body,
          signal: AbortSignal.timeout(120_000),
        }),
      catch: () => failure("failed", "The Drive upload did not finish."),
    });
    if (response.status === 200 || response.status === 201) {
      const json = yield* Effect.tryPromise({
        try: () => response.json() as Promise<{ id?: unknown }>,
        catch: () => failure("failed", "Drive answered without an id."),
      }).pipe(Effect.orElseSucceed((): { id?: unknown } => ({})));
      return typeof json.id === "string" ? json.id : null;
    }
    if (response.status !== 308)
      return yield* failure("failed", `Drive answered ${response.status}.`);
    start = end;
  } while (start < size);
  return null;
}, Effect.scoped);

export const makeFiles = (
  jobs: SecretJobsService,
  keystone: KeystoneGatewayService,
  roots: FilesRoots,
  env: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path },
  fetcher: typeof fetch = fetch,
): FilesService => {
  const { fs, path } = env;
  const withEnv = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const allow = (target: string) =>
    withEnv(resolveAllowed(roots, target)).pipe(
      Effect.mapError((error) =>
        failure("not-allowed", isPathNotAllowed(error) ? error.message : "Path not allowed."),
      ),
    );

  const list: FilesService["list"] = Effect.fn("files.list")(
    function* (input) {
      const root = input.area === "downloads" ? roots.downloads : roots.slpFiles;
      const found: string[] = [];
      yield* walk(fs, path, root, { left: MAX_LIST_ENTRIES }, found);
      const rows: ListedFile[] = [];
      for (const file of found) {
        const described = describePath(path, root, file);
        if (input.client !== undefined && described.client !== input.client) continue;
        if (input.kind !== undefined && described.kind !== input.kind) continue;
        const info = yield* fs.stat(file);
        rows.push({
          path: file,
          name: baseName(file),
          sizeBytes: Number(info.size),
          modifiedAt: DateTime.formatIso(
            Option.match(info.mtime, {
              onNone: () => DateTime.makeUnsafe(0),
              onSome: (date) => DateTime.fromDateUnsafe(date),
            }),
          ),
          ...described,
        });
      }
      return rows
        .toSorted((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
        .slice(0, input.limit ?? 50);
    },
    Effect.mapError(() => failure("failed", "Could not list that folder.")),
  );

  const read: FilesService["read"] = (target) =>
    allow(target).pipe(
      Effect.flatMap((real) =>
        withEnv(readDocumentFile(real)).pipe(
          Effect.mapError((error) =>
            isDocumentReadError(error)
              ? failure(error.code === "too-large" ? "too-large" : "unsupported", error.message)
              : failure("failed", "Could not read that file."),
          ),
        ),
      ),
    );

  const readUrl: FilesService["readUrl"] = (url) =>
    Effect.tryPromise({
      try: async () => {
        const document = await fetchPublicDocument(url, { fetcher });
        return readDocumentBuffer(document.name, document.data);
      },
      catch: (error) =>
        isUnsafeUrl(error)
          ? failure("not-allowed", error.message)
          : isDocumentReadError(error)
            ? failure(error.code === "too-large" ? "too-large" : "unsupported", error.message)
            : failure("failed", "Could not read that link."),
    });

  const readDrive: FilesService["readDrive"] = (fileId) =>
    keystone.call("drive_read", { file: fileId }).pipe(
      Effect.mapError((error) => failure("failed", error.message)),
      Effect.map((content): ReadResult => {
        const text =
          typeof content === "string"
            ? content
            : typeof content === "object" && content !== null && "content" in content
              ? String((content as { content: unknown }).content)
              : JSON.stringify(content);
        return {
          _tag: "Text",
          text: redactSensitiveText(text.slice(0, 1_000_000), sharedSecretRegistry),
          pages: null,
        };
      }),
    );

  const save: FilesService["save"] = (input) =>
    jobs
      .submit(
        {
          _tag: "saveUrl",
          tabId: input.tabId,
          url: input.url,
          client: input.client,
          project: input.project,
          kind: input.kind,
        },
        SAVE_TIMEOUT_MS,
      )
      .pipe(
        Effect.mapError(() => failure("desktop-offline", "The browser app did not answer.")),
        Effect.flatMap((result) => {
          const data = result.data as DownloadPlacement | undefined;
          return result.ok && data !== undefined
            ? Effect.succeed(data)
            : Effect.fail(failure("failed", `The download did not complete (${result.reason}).`));
        }),
      );

  const toDrive: FilesService["toDrive"] = Effect.fn("files.toDrive")(function* (input) {
    const real = yield* allow(input.path);
    const info = yield* fs
      .stat(real)
      .pipe(Effect.mapError(() => failure("failed", "Could not read that file.")));
    const size = Number(info.size);
    const started = yield* keystone
      .call("drive_upload_url", {
        name: baseName(real),
        size_bytes: Math.max(size, 1),
        mime_type: mimeFor(real),
        ...(input.folderId === undefined ? {} : { folder_id: input.folderId }),
      })
      .pipe(Effect.mapError((error) => failure("failed", error.message)));
    const uploadUrl =
      typeof started === "object" && started !== null && "upload_url" in started
        ? String((started as { upload_url: unknown }).upload_url)
        : null;
    if (uploadUrl === null)
      return yield* failure("failed", "Keystone did not return an upload session.");
    const id = yield* uploadToDrive(fs, uploadUrl, real, size, mimeFor(real), fetcher).pipe(
      Effect.mapError((error) =>
        isFilesFailure(error) ? error : failure("failed", "The Drive upload did not finish."),
      ),
    );
    return { driveFileId: id, sizeBytes: size };
  });

  return { roots, list, read, readUrl, readDrive, allow, save, toDrive };
};

export const layer = Layer.effect(
  Files,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return Files.of(
      makeFiles(yield* SecretJobs, yield* KeystoneGateway, defaultRoots(path), { fs, path }),
    );
  }),
).pipe(Layer.provide(Layer.mergeAll(jobsLayer, keystoneLayer)));
