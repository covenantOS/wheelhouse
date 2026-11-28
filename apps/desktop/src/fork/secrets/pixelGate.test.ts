import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { it } from "@effect/vitest";
import { afterEach, describe, expect, vi } from "vite-plus/test";

import { desktopCdpMessage } from "../cdpTaps.ts";
import {
  createGatedFrameWriter,
  gatedCapturePage,
  gatedScreenshot,
  subscribeGatedFrames,
  type PixelGateDeps,
} from "./pixelGate.ts";
import { secretDocuments } from "./secretDocuments.ts";

const WEB_CONTENTS = 52;
const FRAME = { frame: "7:1:1", epoch: 0, url: "http://localhost:3000/login" };

interface SecretProbe {
  revealed: number;
  reveals: Array<{ start: number; end: number | null }>;
}

interface Page {
  readonly deps: PixelGateDeps;
  readonly sent: Array<{ readonly method: string; readonly params?: Record<string, unknown> }>;
  readonly captures: () => number;
  readonly webContents: Electron.WebContents;
  hold: Promise<void>;
  probe: SecretProbe;
}

const page = (attached = true, probe: SecretProbe = { revealed: 0, reveals: [] }): Page => {
  const sent: Page["sent"] = [];
  let captures = 0;
  const state: Page = {
    sent,
    probe,
    hold: Promise.resolve(),
    captures: () => captures,
    deps: {
      senderFor: () =>
        attached
          ? async (method, params) => {
              sent.push({ method, ...(params === undefined ? {} : { params }) });
              if (method === "Page.captureScreenshot") return { data: "fresh-image" };
              return {};
            }
          : null,
      contentsOf: () => ({
        id: WEB_CONTENTS,
        executeJavaScriptInIsolatedWorld: (async () => ({
          bearing: true,
          connected: 1,
          mark: "m1",
          revealed: state.probe.revealed,
          reveals: state.probe.reveals,
        })) as never,
      }),
    },
    webContents: {
      id: WEB_CONTENTS,
      executeJavaScriptInIsolatedWorld: (async () => ({
        bearing: true,
        connected: 1,
        mark: "m1",
        revealed: state.probe.revealed,
        reveals: state.probe.reveals,
      })) as never,
      capturePage: async () => {
        captures += 1;
        await state.hold;
        return { raw: true };
      },
    } as unknown as Electron.WebContents,
  };
  return state;
};

afterEach(() => {
  secretDocuments.clear(WEB_CONTENTS);
});

describe("page images from webContents.capturePage", () => {
  it("returns the raw image of a page that holds no secret", async () => {
    const tab = page();
    const image = await gatedCapturePage(tab.webContents, tab.deps);
    expect((image as unknown as { raw?: boolean }).raw).toBe(true);
    expect(tab.captures()).toBe(1);
  });

  it("returns the compositor image of a marked page untouched while nothing is revealed", async () => {
    secretDocuments.mark(WEB_CONTENTS, FRAME, "m1");
    const tab = page();
    const image = await gatedCapturePage(tab.webContents, tab.deps);
    expect((image as unknown as { raw?: boolean }).raw).toBe(true);
  });

  it("withholds the image while a filled field is revealed", async () => {
    secretDocuments.mark(WEB_CONTENTS, FRAME, "m1");
    const tab = page(true, { revealed: 1, reveals: [{ start: 0, end: null }] });
    await expect(gatedCapturePage(tab.webContents, tab.deps)).rejects.toThrow(/revealed/);
    expect(tab.captures()).toBe(0);
  });

  it("withholds the image when the page cannot be checked", async () => {
    secretDocuments.mark(WEB_CONTENTS, FRAME, "m1");
    const tab = page();
    (
      tab.webContents as { executeJavaScriptInIsolatedWorld: unknown }
    ).executeJavaScriptInIsolatedWorld = async () => {
      throw new Error("renderer gone");
    };
    await expect(gatedCapturePage(tab.webContents, tab.deps)).rejects.toThrow(/withheld/);
  });

  it("does not take the image while a fill is being dispatched", async () => {
    const settle = secretDocuments.begin(WEB_CONTENTS, FRAME);
    const tab = page();
    await expect(gatedCapturePage(tab.webContents, tab.deps)).rejects.toThrow(/withheld/);
    expect(tab.captures()).toBe(0);
    settle("m1");
    await expect(gatedCapturePage(tab.webContents, tab.deps)).resolves.toBeDefined();
  });

  it("withholds an image already in flight when a fill started and settled", async () => {
    const tab = page();
    let release: () => void = () => {};
    tab.hold = new Promise((resolve) => {
      release = resolve;
    });
    const inFlight = gatedCapturePage(tab.webContents, tab.deps);
    await vi.waitFor(() => expect(tab.captures()).toBe(1));
    secretDocuments.begin(WEB_CONTENTS, FRAME)("m1");
    release();
    await expect(inFlight).rejects.toThrow(/withheld/);
  });
});

describe("page screenshots over CDP", () => {
  it("takes the shot on the debugger's own sender and releases it untouched", async () => {
    secretDocuments.mark(WEB_CONTENTS, FRAME, "m1");
    const tab = page();
    const shot = await gatedScreenshot(WEB_CONTENTS, { format: "png" }, tab.deps);
    expect(shot.data).toBe("fresh-image");
    expect(tab.sent).toContainEqual({
      method: "Page.captureScreenshot",
      params: { format: "png" },
    });
  });

  it("rejects while a field is revealed", async () => {
    secretDocuments.mark(WEB_CONTENTS, FRAME, "m1");
    const tab = page(true, { revealed: 1, reveals: [{ start: 0, end: null }] });
    await expect(gatedScreenshot(WEB_CONTENTS, { format: "png" }, tab.deps)).rejects.toThrow(
      /revealed/,
    );
  });

  it("rejects when the tab has no live debugger", async () => {
    await expect(
      gatedScreenshot(WEB_CONTENTS, { format: "png" }, page(false).deps),
    ).rejects.toThrow(/withheld/);
  });
});

const frameEvent = (extra: Record<string, unknown> = {}) => ({
  sessionId: 3,
  data: "ZnJhbWUtYnl0ZXM=",
  metadata: {
    deviceWidth: 800,
    deviceHeight: 600,
    offsetTop: 0,
    timestamp: 4_000_000_000,
  },
  ...extra,
});

describe("screencast frames for a tap", () => {
  it("delivers a frame of a page with no secret unchanged, and acknowledges it", async () => {
    const tab = page();
    const frames: Array<unknown> = [];
    const stop = subscribeGatedFrames(
      WEB_CONTENTS,
      { format: "png" },
      (frame) => frames.push(frame),
      tab.deps,
    );
    expect(tab.sent[0]).toEqual({ method: "Page.startScreencast", params: { format: "png" } });
    desktopCdpMessage(WEB_CONTENTS, "Page.screencastFrame", frameEvent());
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(tab.sent).toContainEqual({
      method: "Page.screencastFrameAck",
      params: { sessionId: 3 },
    });
    stop();
  });

  it("delivers a marked-page frame untouched while nothing is revealed", async () => {
    secretDocuments.mark(WEB_CONTENTS, FRAME, "m1");
    const tab = page();
    const frames: Array<{ data: string } | null> = [];
    const stop = subscribeGatedFrames(
      WEB_CONTENTS,
      { format: "png" },
      (frame) => frames.push(frame),
      tab.deps,
    );
    desktopCdpMessage(WEB_CONTENTS, "Page.screencastFrame", frameEvent());
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(frames[0]?.data).toBe("ZnJhbWUtYnl0ZXM=");
    stop();
  });

  it("delivers a placeholder during reveal and resumes frames after hiding", async () => {
    secretDocuments.mark(WEB_CONTENTS, FRAME, "m1");
    const tab = page();
    const frames: Array<{ data: string } | null> = [];
    const stop = subscribeGatedFrames(
      WEB_CONTENTS,
      { format: "png" },
      (frame) => frames.push(frame),
      tab.deps,
    );
    tab.probe = { revealed: 1, reveals: [{ start: 0, end: null }] };
    desktopCdpMessage(WEB_CONTENTS, "Page.screencastFrame", frameEvent());
    await vi.waitFor(() => expect(frames).toEqual([null]));
    tab.probe = { revealed: 0, reveals: [{ start: 0, end: 1 }] };
    desktopCdpMessage(
      WEB_CONTENTS,
      "Page.screencastFrame",
      frameEvent({ sessionId: 4, metadata: { timestamp: 9_999_999 } }),
    );
    await vi.waitFor(() => expect(frames).toHaveLength(2));
    expect(frames[1]?.data).toBe("ZnJhbWUtYnl0ZXM=");
    stop();
  });

  it("withholds a frame while a fill is under way and one taken inside a reveal window", async () => {
    const settle = secretDocuments.begin(WEB_CONTENTS, FRAME);
    const tab = page();
    const frames: Array<unknown> = [];
    const stop = subscribeGatedFrames(
      WEB_CONTENTS,
      { format: "png" },
      (frame) => frames.push(frame),
      tab.deps,
    );
    desktopCdpMessage(WEB_CONTENTS, "Page.screencastFrame", frameEvent());
    await vi.waitFor(() => expect(frames).toEqual([null]));
    settle("m1");
    secretDocuments.clear(WEB_CONTENTS);
    secretDocuments.mark(WEB_CONTENTS, FRAME, "m1");
    const revealed = page(true, {
      revealed: 0,
      reveals: [{ start: 0, end: Number.MAX_SAFE_INTEGER }],
    });
    stop();
    const stopAgain = subscribeGatedFrames(
      WEB_CONTENTS,
      { format: "png" },
      (frame) => frames.push(frame),
      revealed.deps,
    );
    desktopCdpMessage(
      WEB_CONTENTS,
      "Page.screencastFrame",
      frameEvent({ sessionId: 4, metadata: { timestamp: 9_999_999 } }),
    );
    await vi.waitFor(() => expect(frames).toEqual([null, null]));
    stopAgain();
  });

  it("does not deliver to a tab nobody subscribed for", async () => {
    const tab = page();
    desktopCdpMessage(WEB_CONTENTS, "Page.screencastFrame", frameEvent());
    expect(tab.sent).toEqual([]);
  });
});

describe("the recorder's frame writer", () => {
  it.effect(
    "writes frames, repeats the last path between frames, and returns null once one is withheld",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectory({
          prefix: "slpb-l14-gate-",
        });
        yield* Effect.gen(function* () {
          secretDocuments.mark(WEB_CONTENTS, FRAME, "m1");
          const tab = page();
          const writer = createGatedFrameWriter(tab.deps);
          const recording = { webContentsId: WEB_CONTENTS, directory };
          const first = yield* Effect.promise(async () => {
            expect(await writer.writeMaskedFrame(recording)).toBeNull();
            expect(tab.sent.filter((call) => call.method === "Page.startScreencast")).toHaveLength(
              1,
            );
            desktopCdpMessage(WEB_CONTENTS, "Page.screencastFrame", frameEvent());
            let written = null as { readonly path: string } | null;
            await vi.waitFor(async () => {
              written = await writer.writeMaskedFrame(recording);
              expect(written).not.toBeNull();
            });
            return written!;
          });
          expect(Buffer.from(yield* fs.readFile(first.path)).toString("base64")).toBe(
            "ZnJhbWUtYnl0ZXM=",
          );
          yield* Effect.promise(async () => {
            expect(await writer.writeMaskedFrame(recording)).toEqual(first);
            expect(tab.sent.filter((call) => call.method === "Page.startScreencast")).toHaveLength(
              1,
            );
            const settle = secretDocuments.begin(WEB_CONTENTS, FRAME);
            desktopCdpMessage(WEB_CONTENTS, "Page.screencastFrame", frameEvent());
            await vi.waitFor(async () =>
              expect(await writer.writeMaskedFrame(recording)).toBeNull(),
            );
            settle("m1");
          });
        }).pipe(
          Effect.ensuring(
            fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore),
          ),
        );
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
