/**
 * The folders agents may list, read and upload from: SLP Files, Downloads and any folder Will adds
 * in `SLP_FILES_ALLOWED` (path-delimited). A path outside them, or one that resolves outside
 * through a link, is refused: `files_upload` must never become a way to send `~/.ssh` to a site.
 */
import * as NodeOS from "node:os";

import { DEFAULT_FILES_ROOT_NAME } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export interface FilesRoots {
  readonly slpFiles: string;
  readonly downloads: string;
  readonly extra: ReadonlyArray<string>;
}

type PathService = Path.Path;

export const defaultRoots = (
  path: PathService,
  env: NodeJS.ProcessEnv = process.env,
): FilesRoots => ({
  slpFiles: env["SLP_FILES_ROOT"] ?? path.join(NodeOS.homedir(), DEFAULT_FILES_ROOT_NAME),
  downloads: env["SLP_DOWNLOADS_DIR"] ?? path.join(NodeOS.homedir(), "Downloads"),
  extra: (env["SLP_FILES_ALLOWED"] ?? "")
    .split(path.sep === "\\" ? ";" : ":")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== ""),
});

const allRoots = (roots: FilesRoots): ReadonlyArray<string> => [
  roots.slpFiles,
  roots.downloads,
  ...roots.extra,
];

const within = (path: PathService, root: string, target: string): boolean => {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

export class PathNotAllowed extends Schema.TaggedError<PathNotAllowed>()("PathNotAllowed", {
  message: Schema.String,
}) {}

export const isPathNotAllowed = Schema.is(PathNotAllowed);

/** The real path of `input` when it lies inside an allowed root, else `PathNotAllowed`. */
export const resolveAllowed = Effect.fn("files.resolveAllowed")(function* (
  roots: FilesRoots,
  input: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = yield* fs
    .realPath(path.resolve(input))
    .pipe(
      Effect.mapError(
        () => new PathNotAllowed({ message: "That path does not exist inside an allowed folder." }),
      ),
    );
  for (const root of allRoots(roots)) {
    const realRoot = yield* fs.realPath(root).pipe(Effect.option);
    if (Option.isSome(realRoot) && within(path, realRoot.value, real)) return real;
  }
  return yield* new PathNotAllowed({ message: "That path is outside the folders agents may use." });
});

export interface ListedFile {
  readonly path: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly modifiedAt: string;
  readonly client: string | null;
  readonly project: string | null;
  readonly kind: string | null;
}
