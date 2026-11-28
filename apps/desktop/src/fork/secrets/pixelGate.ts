/**
 * The one gate for pixels of a guest tab: each path yields the image as the compositor painted it
 * or nothing. Broker-filled fields are masked at the source; a capture overlapping a fill or a
 * revealed field is withheld. `pixelGate.lint.test.ts` fails when other fork code names a raw
 * capture call.
 */
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { rawCdpSender, registerPixelSink } from "../cdpTaps.ts";
import { gateScreencastFrame, maskedScreenshot, type CapturableContents } from "./frameMaskLive.ts";

type CdpSender = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

export interface PixelGateDeps {
  readonly senderFor?: (webContentsId: number) => CdpSender | null;
  readonly contentsOf?: (webContentsId: number) => CapturableContents | null;
}

const liveContents = async (webContentsId: number): Promise<CapturableContents | null> => {
  const { webContents } = await import("electron");
  const contents = webContents.fromId(webContentsId);
  return contents === undefined || contents.isDestroyed() ? null : contents;
};

const withheld = (reason: string): Error => new Error(reason);

/**
 * `webContents.capturePage()` through the gate. Resolves the page's image or rejects while any
 * marked field is revealed or a fill is under way. The only call of the raw capture, and it runs
 * inside the window the probes bracket before anything is released.
 */
export const gatedCapturePage = async (
  webContents: Electron.WebContents,
  _deps: PixelGateDeps = {},
): Promise<Electron.NativeImage> =>
  (await maskedScreenshot(webContents, () => webContents.capturePage())) as Electron.NativeImage;

/**
 * A page screenshot as base64 (fix mode, the meeting copilot): released or rejected. Uses the
 * debugger's own sender, never a tap's.
 */
export const gatedScreenshot = async (
  webContentsId: number,
  params: Record<string, unknown>,
  deps: PixelGateDeps = {},
): Promise<{ readonly data: string }> => {
  const send = (deps.senderFor ?? rawCdpSender)(webContentsId);
  const contents = await (deps.contentsOf ?? liveContents)(webContentsId);
  if (send === null || contents === null)
    throw withheld("Capture withheld: the tab is not attached.");
  const taken = (await maskedScreenshot(contents, () =>
    send("Page.captureScreenshot", params),
  )) as {
    data?: unknown;
  };
  if (typeof taken.data !== "string") throw withheld("Capture withheld: no image.");
  return { data: taken.data };
};

interface ScreencastOptions {
  readonly format: "jpeg" | "png";
  readonly quality?: number;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly everyNthFrame?: number;
}

interface GatedFrame {
  readonly data: string;
  readonly metadata: Record<string, unknown> | undefined;
}

type FrameListener = (frame: GatedFrame | null) => void;

interface Subscription {
  readonly listeners: Set<FrameListener>;
  readonly deps: PixelGateDeps;
}

const subscriptions = new Map<number, Subscription>();

const quietly = (sent: Promise<unknown> | undefined) => {
  void sent?.catch(() => undefined);
};

registerPixelSink({
  frame: (webContentsId, params) => {
    const subscription = subscriptions.get(webContentsId);
    if (subscription === undefined || subscription.listeners.size === 0) return;
    const { deps } = subscription;
    const send = (deps.senderFor ?? rawCdpSender)(webContentsId);
    if (send === null) return;
    quietly(send("Page.screencastFrameAck", { sessionId: params["sessionId"] }));
    void Promise.resolve((deps.contentsOf ?? liveContents)(webContentsId))
      .then((contents) => (contents === null ? null : gateScreencastFrame(contents, params)))
      .then((frame) => {
        const data = frame?.["data"];
        const delivered: GatedFrame | null =
          frame === null || frame === undefined || typeof data !== "string"
            ? null
            : { data, metadata: frame["metadata"] as Record<string, unknown> | undefined };
        for (const listener of subscriptions.get(webContentsId)?.listeners ?? [])
          listener(delivered);
      })
      .catch(() => {
        for (const listener of subscriptions.get(webContentsId)?.listeners ?? []) listener(null);
      });
  },
  detached: (webContentsId) => {
    subscriptions.delete(webContentsId);
  },
});

/**
 * A tap's way to get screencast frames: each one arrives masked, or as null when it was withheld.
 * Starts the screencast on the debugger. A detach drops every subscription, so subscribe again
 * after an attach. Subscribing the same listener again does nothing.
 */
export const subscribeGatedFrames = (
  webContentsId: number,
  options: ScreencastOptions,
  onFrame: FrameListener,
  deps: PixelGateDeps = {},
): (() => void) => {
  const send = (deps.senderFor ?? rawCdpSender)(webContentsId);
  if (send === null) throw new Error("The tab is not attached.");
  const subscription = subscriptions.get(webContentsId) ?? { listeners: new Set(), deps };
  const unsubscribe = () => {
    subscription.listeners.delete(onFrame);
    if (subscription.listeners.size === 0 && subscriptions.get(webContentsId) === subscription)
      subscriptions.delete(webContentsId);
  };
  if (subscriptions.get(webContentsId) === subscription && subscription.listeners.has(onFrame))
    return unsubscribe;
  subscriptions.set(webContentsId, subscription);
  subscription.listeners.add(onFrame);
  quietly(send("Page.startScreencast", { ...options }));
  return unsubscribe;
};

const RECORDER_SCREENCAST: ScreencastOptions = {
  format: "jpeg",
  quality: 70,
  maxWidth: 1440,
  maxHeight: 900,
  everyNthFrame: 15,
};

interface FrameWriterRecording {
  readonly webContentsId: number;
  readonly directory: string;
}

interface WriterState {
  latest: GatedFrame | null;
  withheld: boolean;
  lastPath: string | null;
  readonly listener: FrameListener;
}

/**
 * Persists masked frames for a recorder: each call writes the newest masked frame of the tab into
 * `directory` and resolves its path. Resolves the previous path while no new frame has arrived,
 * and null while the newest frame was withheld or none has arrived. Starts the tab's gated
 * screencast on first use and again after a detach.
 */
export const createGatedFrameWriter = (deps: PixelGateDeps = {}) => {
  const states = new Map<number, WriterState>();
  let sequence = 0;
  const stateOf = (webContentsId: number): WriterState => {
    const existing = states.get(webContentsId);
    if (existing !== undefined) return existing;
    const created: WriterState = {
      latest: null,
      withheld: false,
      lastPath: null,
      listener: (frame) => {
        if (frame === null) {
          created.withheld = true;
          created.latest = null;
          return;
        }
        created.withheld = false;
        created.latest = frame;
      },
    };
    states.set(webContentsId, created);
    return created;
  };
  return {
    writeMaskedFrame: async (
      recording: FrameWriterRecording,
    ): Promise<{ readonly path: string } | null> => {
      const state = stateOf(recording.webContentsId);
      try {
        subscribeGatedFrames(recording.webContentsId, RECORDER_SCREENCAST, state.listener, deps);
      } catch {
        return null;
      }
      const frame = state.latest;
      state.latest = null;
      if (frame === null) {
        if (state.withheld || state.lastPath === null) return null;
        return { path: state.lastPath };
      }
      const path = `${recording.directory}/frame-${String(sequence++).padStart(8, "0")}.jpg`;
      await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          yield* fs.makeDirectory(recording.directory, { recursive: true });
          yield* fs.writeFile(path, Uint8Array.from(Buffer.from(frame.data, "base64")));
        }).pipe(Effect.provide(NodeFileSystem.layer)),
      );
      state.lastPath = path;
      return { path };
    },
  };
};
