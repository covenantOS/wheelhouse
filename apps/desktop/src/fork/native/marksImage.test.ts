import * as NodeZlib from "node:zlib";

import type { VisionMark } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { cellCenter, drawMarks, encodePng, gridCells } from "./marksImage.ts";

describe("marks image", () => {
  it("grid cells cover partial edges and keep screen-space origin", () => {
    const cells = gridCells({ x: -10, y: 20, width: 25, height: 26 });
    expect(cells).toHaveLength(4);
    expect(cells[3]).toEqual({ x: 14, y: 44, width: 1, height: 2 });
    expect(cellCenter(cells[0]!)).toEqual([2, 32]);
  });

  it("encodes a real PNG that inflates back to the same pixels", () => {
    const pixels = new Uint8Array(2 * 2 * 4).fill(9);
    const png = encodePng(pixels, 2, 2);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // IHDR width/height
    expect(new DataView(png.buffer).getUint32(16)).toBe(2);
    expect(new DataView(png.buffer).getUint32(20)).toBe(2);
    // Find the IDAT chunk and inflate it.
    const idatLen = new DataView(png.buffer).getUint32(8 + 25);
    const idat = png.subarray(8 + 25 + 8, 8 + 25 + 8 + idatLen);
    const raw = NodeZlib.inflateSync(idat);
    // filter byte + stride per row
    expect(raw.length).toBe(2 * (1 + 8));
    expect([...raw.subarray(1, 5)]).toEqual([9, 9, 9, 9]);
  });

  it("draws an accent box and label into the buffer at origin-relative coords", () => {
    const w = 40;
    const h = 40;
    const pixels = new Uint8Array(w * h * 4);
    drawMarks(
      pixels,
      w,
      h,
      [
        {
          id: 1 as VisionMark["id"],
          source: "ax",
          label: "x",
          box: { x: 105, y: 105, width: 10, height: 10 },
        },
      ],
      { x: 100, y: 100 },
    );
    // Bottom border pixel of the mark box at image (10,14) should be the accent color;
    // the label sits on the box's top edge.
    const i = (14 * w + 10) * 4;
    expect([pixels[i], pixels[i + 1], pixels[i + 2]]).toEqual([0x4c, 0x9a, 0xff]);
    // Something non-zero above the box, the label.
    const labelRegion = pixels.subarray(0, 5 * w * 4);
    expect(labelRegion.some((b) => b !== 0)).toBe(true);
  });
});
