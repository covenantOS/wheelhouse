import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { placeServerDownload } from "./ServerDownloadSorter.ts";
import { onServerDownloadSaved, serverDownloadSaved } from "./serverDownloads.ts";

const event = (path: string, fileName: string, pageUrl: string) => ({
  tabId: "tab_1",
  fileName,
  path,
  sizeBytes: 5,
  url: `${pageUrl}export`,
  pageUrl,
});

it.live("files a copy under the matched client and the kind, and keeps the original", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const source = path.join(root, "incoming", "abc");
    yield* fs.makeDirectory(path.dirname(source), { recursive: true });
    yield* fs.writeFileString(source, "hello");
    const roots = {
      slpFiles: path.join(root, "SLP Files"),
      downloads: path.join(root, "dl"),
      extra: [],
    };
    const clientFor = (origin: string) =>
      Effect.succeed(origin === "https://app.towbook.com" ? "kincaid-electric" : null);

    const first = yield* placeServerDownload(
      roots,
      clientFor,
      event(source, "invoice-1042.pdf", "https://app.towbook.com/"),
    );
    const again = yield* placeServerDownload(
      roots,
      clientFor,
      event(source, "invoice-1042.pdf", "https://app.towbook.com/"),
    );
    const stranger = yield* placeServerDownload(
      roots,
      clientFor,
      event(source, "photo.png", "https://example.test/"),
    );
    const relative = (target: string) => path.relative(roots.slpFiles, target).split(path.sep);
    expect(relative(first).slice(0, 3)).toEqual(["kincaid-electric", "General", "Invoices"]);
    expect(relative(first)[3]).toMatch(/^\d{4}-\d{2}-\d{2} invoice-1042\.pdf$/);
    expect(relative(again)[3]).toMatch(/ invoice-1042 \(2\)\.pdf$/);
    expect(relative(stranger).slice(0, 3)).toEqual(["Personal", "General", "Images"]);
    expect(yield* fs.readFileString(first)).toBe("hello");
    expect(yield* fs.exists(source)).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("calls every registered hook once and survives a throwing one", () => {
  const seen: string[] = [];
  const offThrow = onServerDownloadSaved(() => {
    throw new Error("boom");
  });
  const offSeen = onServerDownloadSaved((entry) => seen.push(entry.fileName));
  serverDownloadSaved(event("/tmp/a", "a.csv", "https://x.test/"));
  offThrow();
  offSeen();
  serverDownloadSaved(event("/tmp/b", "b.csv", "https://x.test/"));
  expect(seen).toEqual(["a.csv"]);
});
