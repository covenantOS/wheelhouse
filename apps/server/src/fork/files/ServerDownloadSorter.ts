/**
 * Files a copy of every download a Lewis tab completes under
 * `<SLP Files>/<Client|Personal>/General/<Kind>/<yyyy-mm-dd> <name>`, like the desktop sorter does
 * for agent tabs. The client comes from the page's host through Keystone's client list. The tab's
 * own download offer keeps its original, so the viewer's save still works.
 */
import {
  fileKindFromName,
  GENERAL_PROJECT_FOLDER,
  PERSONAL_CLIENT_FOLDER,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";

import { ClientDirectory, layerClientDirectory } from "./clients.ts";
import { defaultRoots, type FilesRoots } from "./roots.ts";
import { onServerDownloadSaved, type ServerDownloadSaved } from "./serverDownloads.ts";

const UNSAFE_NAME = /[<>:"/\\|?*\u0000-\u001f]/g;

const safeName = (name: string): string => {
  const cleaned = name
    .replace(UNSAFE_NAME, " ")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+/, "")
    .trim();
  return cleaned === "" ? "download" : cleaned.slice(0, 160);
};

const originOf = (url: string): string | null => (URL.canParse(url) ? new URL(url).origin : null);

export const placeServerDownload = Effect.fn("files.placeServerDownload")(function* (
  roots: FilesRoots,
  clientForOrigin: (origin: string) => Effect.Effect<string | null>,
  event: ServerDownloadSaved,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const origin = originOf(event.pageUrl);
  const client = origin === null ? null : yield* clientForOrigin(origin);
  const kind = fileKindFromName(event.fileName, null);
  const dir = path.join(
    roots.slpFiles,
    client ?? PERSONAL_CLIENT_FOLDER,
    GENERAL_PROJECT_FOLDER,
    kind,
  );
  const day = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis)).slice(0, 10);
  const base = `${day} ${safeName(event.fileName)}`;
  yield* fs.makeDirectory(dir, { recursive: true });
  const extension = path.extname(base);
  const stem = extension === "" ? base : base.slice(0, -extension.length);
  let target = path.join(dir, base);
  for (let n = 2; yield* fs.exists(target); n += 1) {
    target = path.join(dir, `${stem} (${n})${extension}`);
  }
  yield* fs.copyFile(event.path, target);
  return target;
});

export class ServerDownloadSorter extends Context.Service<
  ServerDownloadSorter,
  { readonly active: true }
>()("t3/fork/files/ServerDownloadSorter") {}

export const layer = Layer.effect(
  ServerDownloadSorter,
  Effect.gen(function* () {
    const directory = yield* ClientDirectory;
    const roots = defaultRoots(yield* Path.Path);
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const runFork = Effect.runForkWith(context);
    const scope = yield* Effect.scope;
    const off = onServerDownloadSaved((event) => {
      runFork(placeServerDownload(roots, directory.clientForOrigin, event).pipe(Effect.ignore));
    });
    yield* Scope.addFinalizer(scope, Effect.sync(off));
    return ServerDownloadSorter.of({ active: true });
  }),
).pipe(Layer.provide(layerClientDirectory));
