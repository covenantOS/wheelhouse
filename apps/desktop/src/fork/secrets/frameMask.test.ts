import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { revealExposes, revealOverlaps, screencastFrameTimeMs } from "./frameMask.ts";
import {
  captureStamp,
  gateScreencastFrame,
  interceptSecretFrame,
  maskSecretScreenshot,
} from "./frameMaskLive.ts";
import { secretDocuments } from "./secretDocuments.ts";

const NOW_MS = 4_000_000_000_000;
const NOW_SECONDS = NOW_MS / 1_000;

describe("frame moments", () => {
  it("reads a screencast frame's wall-clock millisecond timestamp", () => {
    expect(screencastFrameTimeMs({ metadata: { timestamp: NOW_SECONDS } })).toBe(NOW_MS);
    expect(screencastFrameTimeMs({})).toBeNull();
    expect(screencastFrameTimeMs({ metadata: { timestamp: "soon" } })).toBeNull();
  });

  it("exposes a moment inside an unmasked stretch, with slack, and not outside it", () => {
    const windows = [
      { start: 1_000, end: 2_000 },
      { start: 9_000, end: null },
    ];
    expect(revealExposes(windows, 1_500)).toBe(true);
    expect(revealExposes(windows, 9_500)).toBe(true);
    expect(revealExposes(windows, 900)).toBe(true);
    expect(revealExposes(windows, 2_200)).toBe(true);
    expect(revealExposes(windows, 5_000)).toBe(false);
    expect(revealExposes(windows, 500)).toBe(false);
    expect(revealExposes(windows, null)).toBe(true);
    expect(revealExposes([], null)).toBe(false);
    expect(revealExposes([], 1_500)).toBe(false);
  });

  it("overlaps a capture bracket with any unmasked stretch", () => {
    const windows = [
      { start: 1_000, end: 2_000 },
      { start: 9_000, end: null },
    ];
    expect(revealOverlaps(windows, 3_000, 4_000)).toBe(false);
    expect(revealOverlaps(windows, 1_900, 4_000)).toBe(true);
    expect(revealOverlaps(windows, 3_000, 9_100)).toBe(true);
    expect(revealOverlaps(windows, 100, 500)).toBe(false);
    expect(revealOverlaps([], 0, 1_000)).toBe(false);
  });
});

describe("relay seams", () => {
  afterEach(() => secretDocuments.clear(99));

  const guest = (isolated: () => Promise<unknown>) =>
    ({ id: 99, executeJavaScriptInIsolatedWorld: isolated }) as unknown as Electron.WebContents;

  const debuggeeOf = (sendCommand: ReturnType<typeof vi.fn>) =>
    ({ sendCommand }) as unknown as Electron.Debugger;

  const markedPage = (state: Record<string, unknown>) =>
    guest(async () => ({
      bearing: true,
      connected: 1,
      mark: "m1",
      revealed: 0,
      reveals: [],
      ...state,
    }));

  it("passes a page without a filled secret straight through", async () => {
    const debuggee = debuggeeOf(vi.fn());
    const result = { data: "untouched" };
    expect(
      await maskSecretScreenshot(
        guest(async () => ({})),
        debuggee,
        {},
        result,
        0,
      ),
    ).toBe(result);
    expect(
      interceptSecretFrame(
        guest(async () => ({})),
        debuggee,
        "Page.screencastFrame",
        {},
        "",
        () => {},
      ),
    ).toBe(false);
  });

  it("withholds a screenshot and drops a frame when the page cannot be checked", async () => {
    secretDocuments.mark(99, { frame: "1:1:1", epoch: 0, url: "https://acme.test/" }, "m1");
    const sendCommand = vi.fn(async () => {
      throw new Error("no debugger");
    });
    const debuggee = debuggeeOf(sendCommand);
    const broken = guest(async () => {
      throw new Error("renderer gone");
    });
    await expect(
      maskSecretScreenshot(
        broken,
        debuggee,
        {},
        { data: "stale" },
        captureStamp(broken as { id: number }),
      ),
    ).rejects.toThrow(/withheld/i);
    const forwarded: unknown[] = [];
    expect(
      interceptSecretFrame(
        broken,
        debuggee,
        "Page.screencastFrame",
        { data: "x", sessionId: 7 },
        "",
        (frame) => forwarded.push(frame),
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith("Page.screencastFrameAck", { sessionId: 7 }),
    );
    expect(forwarded).toEqual([]);
  });

  it("withholds screenshots and frames of a document while a fill is dispatched, and after, by frame time", async () => {
    const forwarded: unknown[] = [];
    const sendCommand = vi.fn(async () => undefined);
    const debuggee = debuggeeOf(sendCommand);
    const page = markedPage({});
    const frameAt = (seconds: number, sessionId: number) => ({
      data: "x",
      sessionId,
      metadata: { timestamp: seconds },
    });
    const intercept = (seconds: number, sessionId: number) =>
      interceptSecretFrame(
        page,
        debuggee,
        "Page.screencastFrame",
        frameAt(seconds, sessionId),
        "",
        (frame) => forwarded.push(frame),
      );
    const stamp = captureStamp(page);
    const settle = secretDocuments.begin(
      99,
      { frame: "1:1:1", epoch: 0, url: "https://acme.test/" },
      10_000,
    );
    await expect(
      maskSecretScreenshot(page, debuggee, {}, { data: "x" }, captureStamp(page)),
    ).rejects.toThrow(/being filled/);
    expect(intercept(10.1, 1)).toBe(true);
    await vi.waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith("Page.screencastFrameAck", { sessionId: 1 }),
    );
    settle("m1", { at: 10_200 });
    await expect(maskSecretScreenshot(page, debuggee, {}, { data: "x" }, stamp)).rejects.toThrow(
      /being filled/,
    );
    expect(intercept(10.15, 2)).toBe(true);
    await vi.waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith("Page.screencastFrameAck", { sessionId: 2 }),
    );
    expect(forwarded).toEqual([]);
  });

  it("withholds a frame with no timestamp once a fill has happened", async () => {
    const sendCommand = vi.fn(async () => undefined);
    const debuggee = debuggeeOf(sendCommand);
    const page = markedPage({});
    secretDocuments.begin(
      99,
      { frame: "1:1:1", epoch: 0, url: "https://acme.test/" },
      10_000,
    )("m1", {
      at: 10_200,
    });
    expect(
      interceptSecretFrame(
        page,
        debuggee,
        "Page.screencastFrame",
        { data: "x", sessionId: 5 },
        "",
        () => {},
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith("Page.screencastFrameAck", { sessionId: 5 }),
    );
  });
});

describe("revealed fields: frames are withheld whole, never masked by geometry", () => {
  afterEach(() => secretDocuments.clear(99));

  const guest = (isolated: () => Promise<unknown>) =>
    ({ id: 99, executeJavaScriptInIsolatedWorld: isolated }) as unknown as Electron.WebContents;

  const markedPage = (state: Record<string, unknown>) =>
    guest(async () => ({
      bearing: true,
      connected: 1,
      mark: "m1",
      revealed: 0,
      reveals: [],
      ...state,
    }));

  const debuggeeOf = (sendCommand: ReturnType<typeof vi.fn>) =>
    ({ sendCommand }) as unknown as Electron.Debugger;

  it("withholds a screencast frame while a filled field is revealed, even with steady geometry", async () => {
    secretDocuments.mark(99, { frame: "1:1:1", epoch: 0, url: "https://acme.test/" }, "m1");
    const sendCommand = vi.fn(async () => {
      throw new Error("no debugger calls: nothing needs measuring");
    });
    const debuggee = debuggeeOf(sendCommand);
    const page = markedPage({ revealed: 1, reveals: [{ start: NOW_MS - 5_000, end: null }] });
    const forwarded: Array<Record<string, unknown>> = [];
    expect(
      interceptSecretFrame(
        page,
        debuggee,
        "Page.screencastFrame",
        { data: "frame-data", sessionId: 3, metadata: { timestamp: NOW_SECONDS } },
        "",
        (frame) => forwarded.push(frame),
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith("Page.screencastFrameAck", { sessionId: 3 }),
    );
    expect(forwarded).toEqual([]);
  });

  it("withholds a frame stamped inside a reveal window after the field was hidden again", async () => {
    secretDocuments.mark(99, { frame: "1:1:1", epoch: 0, url: "https://acme.test/" }, "m1");
    const sendCommand = vi.fn(async () => {
      throw new Error("no debugger calls: nothing needs measuring");
    });
    const debuggee = debuggeeOf(sendCommand);
    const page = markedPage({
      revealed: 0,
      reveals: [{ start: NOW_MS - 20_000, end: NOW_MS - 10_000 }],
    });
    const forwarded: Array<Record<string, unknown>> = [];
    const stale = {
      data: "frame-data",
      sessionId: 4,
      metadata: { timestamp: (NOW_MS - 15_000) / 1_000 },
    };
    expect(
      interceptSecretFrame(page, debuggee, "Page.screencastFrame", stale, "", (frame) =>
        forwarded.push(frame),
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith("Page.screencastFrameAck", { sessionId: 4 }),
    );
    expect(forwarded).toEqual([]);
  });

  it("withholds a frame when the reveal state is malformed instead of failing open", async () => {
    secretDocuments.mark(99, { frame: "1:1:1", epoch: 0, url: "https://acme.test/" }, "m1");
    const frame = { data: "frame-data", metadata: { timestamp: NOW_SECONDS } };
    for (const state of [
      { revealed: Number.NaN, reveals: [] },
      { revealed: 0, reveals: [{ start: Number.NaN, end: null }] },
      { revealed: 0, reveals: [{ start: NOW_MS, end: NOW_MS - 1 }] },
    ]) {
      expect(await gateScreencastFrame(markedPage(state), frame)).toBeNull();
    }
  });

  it("forwards a masked-at-source frame byte-identical: no geometry mask is ever applied", async () => {
    secretDocuments.mark(99, { frame: "1:1:1", epoch: 0, url: "https://acme.test/" }, "m1");
    const sendCommand = vi.fn(async () => {
      throw new Error("no debugger calls: nothing needs measuring");
    });
    const debuggee = debuggeeOf(sendCommand);
    const page = markedPage({ revealed: 0, reveals: [] });
    const forwarded: Array<Record<string, unknown>> = [];
    const frame = {
      data: "frame-data",
      sessionId: 5,
      metadata: { timestamp: NOW_SECONDS },
    };
    expect(
      interceptSecretFrame(page, debuggee, "Page.screencastFrame", frame, "", (f) =>
        forwarded.push(f),
      ),
    ).toBe(true);
    await vi.waitFor(() => expect(forwarded).toHaveLength(1));
    expect(forwarded[0]).toBe(frame);
    expect(sendCommand.mock.calls).toEqual([]);
  });

  it("withholds the relay screenshot while a field is revealed, and releases a fresh capture otherwise", async () => {
    secretDocuments.mark(99, { frame: "1:1:1", epoch: 0, url: "https://acme.test/" }, "m1");
    const shot = { data: "fresh" };
    const sendCommand = vi.fn(async (method: string) =>
      method === "Page.captureScreenshot" ? shot : undefined,
    );
    const debuggee = debuggeeOf(sendCommand);
    const revealed = markedPage({ revealed: 1, reveals: [{ start: NOW_MS - 5_000, end: null }] });
    await expect(
      maskSecretScreenshot(
        revealed,
        debuggee,
        {},
        { data: "stale" },
        captureStamp(revealed as { id: number }),
      ),
    ).rejects.toThrow(/revealed/i);
    const masked = markedPage({ revealed: 0, reveals: [] });
    await expect(
      maskSecretScreenshot(
        masked,
        debuggee,
        {},
        { data: "stale" },
        captureStamp(masked as { id: number }),
      ),
    ).resolves.toBe(shot);
  });
});
