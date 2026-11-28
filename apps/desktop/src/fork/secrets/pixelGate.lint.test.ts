import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import { describe, expect, it } from "@effect/vitest";

const nodeLayer = Layer.merge(NodeFileSystem.layer, NodePath.layer);

const sourceRoot = Effect.map(Path.Path, (path) => path.join(import.meta.dirname, "..", ".."));

const RAW_CAPTURE =
  /\.capturePage\s*\(|Page\.captureScreenshot|Page\.startScreencast|Page\.screencastFrame\b|Page\.printToPDF|HeadlessExperimental|\bbeginFrameSubscription\b|\bdesktopCapturer\b|\brawCdpSender\b|\bregisterPixelSink\b/;

const GATE_FILES: ReadonlySet<string> = new Set([
  "fork/secrets/pixelCommands.ts",
  "fork/secrets/pixelGate.ts",
  "fork/secrets/frameMask.ts",
  "fork/secrets/frameMaskLive.ts",
  "fork/cdpTaps.ts",
]);

const UPSTREAM_GUEST_CAPTURE: ReadonlyArray<string> = ["preview/Manager.ts"];

const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

export const rawCaptureLines = (source: string): ReadonlyArray<string> =>
  withoutComments(source)
    .split("\n")
    .filter((line) => RAW_CAPTURE.test(line));

const sourcesUnder = (
  directory: string,
): Effect.Effect<ReadonlyArray<string>, PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const found: string[] = [];
    for (const name of yield* fs.readDirectory(directory)) {
      const full = path.join(directory, name);
      if ((yield* fs.stat(full)).type === "Directory") {
        if (name !== "node_modules") found.push(...(yield* sourcesUnder(full)));
      } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) found.push(full);
    }
    return found;
  });

const offenders = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const src = yield* sourceRoot;
  const flagged: string[] = [];
  for (const file of yield* sourcesUnder(path.join(src, "fork"))) {
    const relative = path.relative(src, file).replaceAll("\\", "/");
    if (GATE_FILES.has(relative)) continue;
    if (rawCaptureLines(yield* fs.readFileString(file)).length > 0) flagged.push(relative);
  }
  return flagged;
});

describe("raw capture is unreachable outside the pixel gate", () => {
  it("catches each way fork code could take pixels", () => {
    for (const line of [
      "const image = await wc.capturePage();",
      'send("Page.captureScreenshot", {})',
      "send('Page.startScreencast', options)",
      'if (method === "Page.screencastFrame") keep(params.data)',
      'await send("Page.printToPDF")',
      'await send("HeadlessExperimental.beginFrame")',
      "guest.beginFrameSubscription(true, onFrame)",
      "desktopCapturer.getSources({ types: [] })",
      'import { rawCdpSender } from "../cdpTaps.ts";',
      'import { registerPixelSink } from "../cdpTaps.ts";',
    ]) {
      expect(rawCaptureLines(line), line).toHaveLength(1);
    }
    expect(rawCaptureLines("// wc.capturePage() is gated\nconst a = 1;")).toEqual([]);
    expect(rawCaptureLines("/** Page.captureScreenshot */\nconst a = 1;")).toEqual([]);
  });

  it.effect("finds no fork file outside the gate that names a raw capture call", () =>
    Effect.gen(function* () {
      expect(yield* offenders).toEqual([]);
    }).pipe(Effect.provide(nodeLayer)),
  );

  it.effect("keeps the upstream preview manager's captures on the gate", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      for (const file of UPSTREAM_GUEST_CAPTURE) {
        const source = yield* fs.readFileString(path.join(yield* sourceRoot, file));
        expect(rawCaptureLines(source).filter((line) => !/gatedCapturePage/.test(line))).toEqual(
          [],
        );
        expect((source.match(/gatedCapturePage\(wc\)/g) ?? []).length).toBe(3);
      }
    }).pipe(Effect.provide(nodeLayer)),
  );
});
