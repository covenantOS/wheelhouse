import { describe, expect, it } from "@effect/vitest";

import { composeMarks } from "./composeMarks.ts";
import { MAX_MARKS } from "./marksImage.ts";

describe("composeMarks", () => {
  it("falls back to the 24 px grid when the tree names nothing", () => {
    const marks = composeMarks({ x: 10, y: 20, width: 48, height: 24 }, []);
    expect(marks.map((m) => m.box)).toEqual([
      { x: 10, y: 20, width: 24, height: 24 },
      { x: 34, y: 20, width: 24, height: 24 },
    ]);
    expect(marks.every((m) => m.source === "grid")).toBe(true);
  });

  it("keeps the tree alone when it covers the window", () => {
    const region = { x: 0, y: 0, width: 240, height: 240 };
    const marks = composeMarks(region, [{ box: region, label: "document: Text" }]);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ id: 1, source: "ax" });
  });

  it("clips a tree box to a region and drops boxes outside it", () => {
    const marks = composeMarks({ x: 0, y: 0, width: 100, height: 100 }, [
      { box: { x: 80, y: 80, width: 100, height: 100 }, label: "button: A" },
      { box: { x: 300, y: 300, width: 10, height: 10 }, label: "button: Far" },
    ]);
    expect(marks.filter((m) => m.source === "ax").map((m) => m.box)).toEqual([
      { x: 80, y: 80, width: 20, height: 20 },
    ]);
  });

  it("grows the grid cell to stay under the mark cap on a large window", () => {
    const marks = composeMarks({ x: 0, y: 0, width: 2560, height: 1400 }, []);
    expect(marks.length).toBeLessThanOrEqual(MAX_MARKS);
    expect(marks.length).toBeGreaterThan(100);
    const last = marks.at(-1)!;
    expect(last.box.x + last.box.width).toBe(2560);
    expect(last.box.y + last.box.height).toBe(1400);
  });
});
