import type { NativeActResult } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { createTabVision, type TabVisionDeps } from "./tabVision.ts";

const PNG_BASE64 = "iVBORw0KGgo=";

const mk = () => {
  const state = {
    signature: "https://x.test/|0,0|1280x800",
    dom: [
      { box: { x: 10, y: 10, width: 100, height: 30 }, label: "Save", kind: "interactive" },
      { box: { x: 0, y: 100, width: 48, height: 48 }, label: "canvas", kind: "canvas" },
    ] as unknown[],
    events: [] as unknown[],
    texts: [] as string[],
    shots: 0,
    overlay: [] as boolean[],
  };
  const deps: TabVisionDeps = {
    webContentsIdFor: (tabId) => (tabId === "tab-1" ? 7 : null),
    gatedScreenshot: async () => {
      state.shots += 1;
      return { data: PNG_BASE64 };
    },
    evaluate: async (_id, expression) => {
      if (expression.includes("querySelectorAll")) return state.dom;
      if (expression.includes("location.href")) return state.signature;
      if (expression.includes("__wh_marks")) {
        state.overlay.push(!expression.includes("?.remove(), true"));
        return true;
      }
      return { x: 0, y: 0, width: 1280, height: 800 };
    },
    contentsOf: () => ({
      sendInputEvent: (input) => state.events.push(input),
      insertText: (text) => state.texts.push(text),
      isDestroyed: () => false,
    }),
    writePng: async (file) => file,
    visionDir: "/tmp/v",
  };
  return { state, vision: createTabVision(deps) };
};

describe("tab vision", () => {
  it("marks the DOM, grids a canvas, draws the overlay only around the gated capture", async () => {
    const { state, vision } = mk();
    const result = await vision.marks("tab-1");
    expect(result.marks.map((m) => m.source)).toEqual(["dom", "grid", "grid", "grid", "grid"]);
    expect(result.marks[0]!.label).toBe("Save");
    expect(state.shots).toBe(1);
    expect(state.overlay).toEqual([true, false]);
    expect(result.capture).toBe(1);
  });

  it("clicks the centre of a mark from the latest capture", async () => {
    const { state, vision } = mk();
    const { capture } = await vision.marks("tab-1");
    const result = await vision.act("tab-1", capture, 1, "click", null);
    expect(result).toEqual({ _tag: "Done", value: null });
    expect(state.events).toEqual([
      { type: "mouseDown", x: 60, y: 25, button: "left", clickCount: 1 },
      { type: "mouseUp", x: 60, y: 25, button: "left", clickCount: 1 },
    ]);
  });

  it("types after the click", async () => {
    const { state, vision } = mk();
    const { capture } = await vision.marks("tab-1");
    await vision.act("tab-1", capture, 1, "type", "hello");
    expect(state.texts).toEqual(["hello"]);
  });

  it("refuses a capture number from before the latest capture", async () => {
    const { vision } = mk();
    const first = await vision.marks("tab-1");
    await vision.marks("tab-1");
    expect(await vision.act("tab-1", first.capture, 1, "click", null)).toMatchObject({
      _tag: "Refused",
      code: "node-gone",
      message: expect.stringContaining("older capture"),
    });
  });

  it("refuses marks after the page scrolls or navigates", async () => {
    const { state, vision } = mk();
    const { capture } = await vision.marks("tab-1");
    state.signature = "https://x.test/|0,400|1280x800";
    const result = (await vision.act("tab-1", capture, 1, "click", null)) as NativeActResult;
    expect(result).toMatchObject({
      _tag: "Refused",
      message: expect.stringContaining("scrolled, resized or navigated"),
    });
    expect(state.events).toEqual([]);
  });

  it("refuses a tab the desktop does not host", async () => {
    const { vision } = mk();
    await expect(vision.marks("tab-9")).rejects.toThrow("does not host");
    expect(await vision.act("tab-9", 1, 1, "click", null)).toMatchObject({ code: "node-gone" });
  });

  it("removes the overlay even when the pixel gate withholds the capture", async () => {
    const { state, vision } = mk();
    const deps = { shots: 0 };
    void deps;
    const gated = createTabVision({
      webContentsIdFor: () => 7,
      gatedScreenshot: async () => {
        throw new Error("Capture withheld: a password or code is being filled into this page.");
      },
      evaluate: async (_id, expression) => {
        if (expression.includes("querySelectorAll")) return [];
        if (expression.includes("location.href")) return "s";
        if (expression.includes("__wh_marks"))
          state.overlay.push(!expression.includes("?.remove(), true"));
        return { x: 0, y: 0, width: 48, height: 24 };
      },
      contentsOf: () => null,
      writePng: async (file) => file,
      visionDir: "/tmp/v",
    });
    await expect(gated.marks("tab-1")).rejects.toThrow("Capture withheld");
    expect(state.overlay).toEqual([true, false]);
    void vision;
  });
});
