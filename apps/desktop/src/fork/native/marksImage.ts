/**
 * Pure pixel work for vision marks: the grid helpers, a dependency-free PNG encoder and numbered
 * mark boxes drawn into an RGBA buffer. Mirrors the server grid in `apps/server/src/fork/vision/grid.ts`.
 */
import * as NodeZlib from "node:zlib";

import type { NativeBounds, VisionMark } from "@t3tools/contracts";

export const gridCells = (bounds: NativeBounds, cellSize = 24): NativeBounds[] => {
  if (!Number.isInteger(cellSize) || cellSize <= 0)
    throw new Error("cellSize must be a positive integer");
  const cells: NativeBounds[] = [];
  for (let y = bounds.y; y < bounds.y + bounds.height; y += cellSize) {
    for (let x = bounds.x; x < bounds.x + bounds.width; x += cellSize) {
      cells.push({
        x,
        y,
        width: Math.min(cellSize, bounds.x + bounds.width - x),
        height: Math.min(cellSize, bounds.y + bounds.height - y),
      });
    }
  }
  return cells;
};

export const MAX_MARKS = 640;

export const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

export const adaptiveCellSize = (bounds: NativeBounds, minCell = 24, maxCells = 600): number => {
  let cell = minCell;
  while (Math.ceil(bounds.width / cell) * Math.ceil(bounds.height / cell) > maxCells) cell += 8;
  return cell;
};

export const intersects = (a: NativeBounds, b: NativeBounds): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export const clipTo = (box: NativeBounds, region: NativeBounds): NativeBounds | null => {
  const x = Math.max(box.x, region.x);
  const y = Math.max(box.y, region.y);
  const right = Math.min(box.x + box.width, region.x + region.width);
  const bottom = Math.min(box.y + box.height, region.y + region.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
};

export const cellCenter = (box: NativeBounds): [number, number] => [
  box.x + box.width / 2,
  box.y + box.height / 2,
];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};

/** Encode raw RGBA pixels as a PNG (filter 0 rows; 8-bit RGBA color type 6). */
export const encodePng = (pixels: Uint8Array, width: number, height: number): Uint8Array => {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const header = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const idat = NodeZlib.deflateSync(raw, { level: 6 });
  const out = new Uint8Array(header.length + 12 + 13 + 12 + idat.length + 12);
  out.set(header, 0);
  out.set(chunk("IHDR", ihdr), header.length);
  out.set(chunk("IDAT", idat), header.length + 25);
  out.set(chunk("IEND", new Uint8Array(0)), header.length + 25 + 12 + idat.length);
  return out;
};

const ACCENT = { r: 0x4c, g: 0x9a, b: 0xff };
const LABEL_BG = { r: 0x14, g: 0x14, b: 0x18 };
const WHITE = { r: 0xff, g: 0xff, b: 0xff };

const setPx = (
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  c: { r: number; g: number; b: number },
): void => {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const i = (y * w + x) * 4;
  buf[i] = c.r;
  buf[i + 1] = c.g;
  buf[i + 2] = c.b;
  buf[i + 3] = 0xff;
};

const fillRect = (
  buf: Uint8Array,
  w: number,
  h: number,
  box: { x: number; y: number; width: number; height: number },
  c: { r: number; g: number; b: number },
): void => {
  for (let y = box.y; y < box.y + box.height; y++)
    for (let x = box.x; x < box.x + box.width; x++) setPx(buf, w, h, x, y, c);
};

const strokeRect = (
  buf: Uint8Array,
  w: number,
  h: number,
  box: { x: number; y: number; width: number; height: number },
  c: { r: number; g: number; b: number },
  t = 2,
): void => {
  for (let i = 0; i < t; i++) {
    fillRect(
      buf,
      w,
      h,
      { x: box.x + i, y: box.y + i, width: box.width - 2 * i, height: t === 1 ? 1 : 1 },
      c,
    );
    fillRect(
      buf,
      w,
      h,
      { x: box.x + i, y: box.y + box.height - 1 - i, width: box.width - 2 * i, height: 1 },
      c,
    );
    fillRect(buf, w, h, { x: box.x + i, y: box.y + i, width: 1, height: box.height - 2 * i }, c);
    fillRect(
      buf,
      w,
      h,
      { x: box.x + box.width - 1 - i, y: box.y + i, width: 1, height: box.height - 2 * i },
      c,
    );
  }
};

/** 5x7 digit/letter glyphs for mark labels (0-9 plus a few letters for `g`, `a`, `d`). */
const GLYPHS: Record<string, ReadonlyArray<number>> = {
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  "3": [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  a: [0x0e, 0x01, 0x0f, 0x11, 0x11, 0x13, 0x0d],
  d: [0x0e, 0x09, 0x09, 0x0e, 0x00, 0x00, 0x00],
  g: [0x00, 0x0d, 0x13, 0x13, 0x0d, 0x01, 0x0e],
};

const drawGlyph = (
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  glyph: ReadonlyArray<number>,
  c: { r: number; g: number; b: number },
): void => {
  for (let row = 0; row < 7; row++) {
    const bits = glyph[row]!;
    for (let col = 0; col < 5; col++) {
      if ((bits >> (4 - col)) & 1) setPx(buf, w, h, x + col, y + row, c);
    }
  }
};

const drawText = (
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  text: string,
  c: { r: number; g: number; b: number },
): void => {
  let cx = x;
  for (const ch of text) {
    const glyph = GLYPHS[ch];
    if (glyph !== undefined) drawGlyph(buf, w, h, cx, y, glyph, c);
    cx += 6;
  }
};

/**
 * Draw every mark's box and number label into an RGBA buffer. `origin` is the screen-space
 * point pixel (0,0) corresponds to, window marks carry window/screen coordinates. `map`, when
 * the capture DPI differs from logical pixels (xa11y `desktopRectToImage`), converts each
 * mark's desktop rect into image space first.
 */
export const drawMarks = (
  pixels: Uint8Array,
  width: number,
  height: number,
  marks: ReadonlyArray<VisionMark>,
  origin: { x: number; y: number },
  map?: (box: NativeBounds) => NativeBounds | null,
): void => {
  for (const mark of marks) {
    const mapped = map?.(mark.box) ?? mark.box;
    const box = {
      x: Math.round(mapped.x - origin.x),
      y: Math.round(mapped.y - origin.y),
      width: Math.round(mapped.width),
      height: Math.round(mapped.height),
    };
    strokeRect(pixels, width, height, box, ACCENT);
    const label = String(mark.id);
    const labelW = label.length * 6 + 2;
    const labelH = 9;
    const lx = Math.max(0, Math.min(box.x, width - labelW));
    const ly = Math.max(0, box.y - labelH - 1);
    fillRect(pixels, width, height, { x: lx, y: ly, width: labelW, height: labelH }, LABEL_BG);
    drawText(pixels, width, height, lx + 1, ly + 1, label, WHITE);
  }
};
