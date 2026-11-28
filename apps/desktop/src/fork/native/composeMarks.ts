/**
 * Set-of-marks composition: named tree nodes first, then the grid over what the tree does not
 * cover. A canvas exposes a few titlebar buttons and nothing inside, so one named node must not
 * switch the grid off.
 */
import type { NativeBounds, VisionMark } from "@t3tools/contracts";

import { adaptiveCellSize, cellCenter, clipTo, gridCells, MAX_MARKS } from "./marksImage.ts";

export interface AxBox {
  readonly box: NativeBounds;
  readonly label: string;
}

const UNCOVERED_FRACTION_FOR_GRID = 0.25;

const inside = (box: NativeBounds, point: readonly [number, number]): boolean =>
  point[0] >= box.x &&
  point[0] < box.x + box.width &&
  point[1] >= box.y &&
  point[1] < box.y + box.height;

export const composeMarks = (
  region: NativeBounds,
  ax: ReadonlyArray<AxBox>,
): ReadonlyArray<VisionMark> => {
  const clipped: AxBox[] = [];
  for (const entry of ax) {
    const box = clipTo(entry.box, region);
    if (box !== null) clipped.push({ box, label: entry.label });
  }
  const axMarks = clipped.slice(0, MAX_MARKS);
  const cells = gridCells(region, adaptiveCellSize(region));
  const uncovered = cells.filter((cell) => {
    const center = cellCenter(cell);
    return !axMarks.some((mark) => inside(mark.box, center));
  });
  const useGrid =
    axMarks.length === 0 || uncovered.length / cells.length > UNCOVERED_FRACTION_FOR_GRID;
  const gridMarks = useGrid ? uncovered : [];
  const marks: VisionMark[] = [];
  for (const entry of axMarks)
    marks.push({
      id: (marks.length + 1) as VisionMark["id"],
      box: entry.box,
      source: "ax",
      label: entry.label.slice(0, 256),
    });
  for (const cell of gridMarks) {
    if (marks.length >= MAX_MARKS) break;
    marks.push({
      id: (marks.length + 1) as VisionMark["id"],
      box: cell,
      source: "grid",
      label: `cell ${marks.length + 1}`,
    });
  }
  return marks;
};
