import type { WheelhouseMachine } from "@t3tools/contracts";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type RoomId = WheelhouseMachine | "you" | "break";

export interface OfficeRoom extends Rect {
  readonly id: RoomId;
  readonly label: string;
  readonly corridorY: number | null;
  readonly reachable: boolean;
}

export interface OfficeSeat extends Point {
  readonly machine: WheelhouseMachine;
  readonly index: number;
  readonly agent: string | null;
}

export interface OfficeLayout {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly rooms: ReadonlyArray<OfficeRoom>;
  readonly seats: ReadonlyArray<OfficeSeat>;
  readonly seatByAgent: ReadonlyMap<string, OfficeSeat>;
  readonly spineX: number;
  readonly inbox: Point;
  readonly willSeat: Point;
  readonly exit: Point;
  readonly botLoop: ReadonlyArray<Point>;
  readonly racks: Rect | null;
  readonly breakTable: Rect;
  readonly queueSlot: (index: number) => Point;
  readonly breakSlot: (index: number) => Point;
  readonly roomOf: (point: Point) => OfficeRoom | null;
}

export const CELL_W = 128;
export const CELL_H = 124;
export const SEAT_TOP = 52;
export const WORKER_DY = 30;
const PAD = 14;
const HEAD = 34;
const GAP = 44;
const MARGIN = 20;
const RIGHT_W = 296;
const YOU_H = 280;
const BREAK_H = 280;
const RACK_H = 40;

const ROOM_LABEL: Record<RoomId, string> = {
  pc: "PC",
  mac: "Mac",
  lewis: "Lewis",
  cloud: "Cloud",
  you: "Your desk",
  break: "Break room",
};

export type OfficeGroups = Readonly<Record<WheelhouseMachine, ReadonlyArray<string | null>>>;

const MIN_DESKS: Record<WheelhouseMachine, number> = { pc: 2, mac: 1, lewis: 2, cloud: 2 };

interface RoomPlan {
  readonly machine: WheelhouseMachine;
  readonly cols: number;
  readonly rows: number;
  readonly desks: number;
}

function plan(machine: WheelhouseMachine, count: number, cols: number): RoomPlan {
  const desks = Math.max(count, MIN_DESKS[machine]);
  const safeCols = Math.max(1, cols);
  return { machine, cols: safeCols, rows: Math.max(1, Math.ceil(desks / safeCols)), desks };
}

const roomWidth = (cols: number) => cols * CELL_W + PAD * 2;
const roomHeight = (rows: number, extraTop = 0) => HEAD + extraTop + rows * CELL_H + PAD;

interface Candidate {
  readonly width: number;
  readonly height: number;
  readonly build: () => OfficeLayout;
}

function candidate(
  width: number,
  groups: OfficeGroups,
  reachable: ReadonlySet<WheelhouseMachine>,
): Candidate {
  const leftW = width - RIGHT_W - MARGIN * 2 - GAP;
  const leftCols = Math.max(2, Math.floor((leftW - PAD * 2) / CELL_W));
  const pc = plan("pc", groups.pc.length, leftCols);
  const cloud = plan("cloud", groups.cloud.length, leftCols);
  const pairCols = Math.max(2, Math.floor((leftW - GAP - PAD * 4) / CELL_W));
  const macNeed = Math.max(groups.mac.length, MIN_DESKS.mac);
  const lewisNeed = Math.max(groups.lewis.length, MIN_DESKS.lewis);
  const macCols = Math.min(
    Math.max(1, Math.round((pairCols * macNeed) / (macNeed + lewisNeed))),
    pairCols - 2,
  );
  const mac = plan("mac", groups.mac.length, Math.max(1, macCols));
  const macW = roomWidth(mac.cols);
  const lewisW = leftW - macW - GAP;
  const lewis = plan("lewis", groups.lewis.length, Math.floor((lewisW - PAD * 2) / CELL_W));
  const rowA = roomHeight(pc.rows);
  const rowB = Math.max(roomHeight(mac.rows), roomHeight(lewis.rows, RACK_H));
  const rowC = roomHeight(cloud.rows);
  const leftH = rowA + rowB + rowC + GAP * 2;
  const breakH = Math.max(BREAK_H, leftH - YOU_H - GAP);
  const rightH = YOU_H + breakH + GAP;
  const height = Math.max(leftH, rightH) + MARGIN * 2;
  const build = (): OfficeLayout => {
    const left = MARGIN;
    const yA = MARGIN;
    const yB = yA + rowA + GAP;
    const yC = yB + rowB + GAP;
    const corridorAB = yA + rowA + GAP / 2;
    const corridorBC = yB + rowB + GAP / 2;
    const corridorBelowC = yC + rowC + GAP / 2;
    const rightX = left + leftW + GAP;
    const spineX = rightX - GAP / 2;
    const rooms: OfficeRoom[] = [
      {
        id: "pc",
        label: ROOM_LABEL.pc,
        x: left,
        y: yA,
        w: leftW,
        h: rowA,
        corridorY: corridorAB,
        reachable: reachable.has("pc"),
      },
      {
        id: "mac",
        label: ROOM_LABEL.mac,
        x: left,
        y: yB,
        w: macW,
        h: rowB,
        corridorY: corridorAB,
        reachable: reachable.has("mac"),
      },
      {
        id: "lewis",
        label: ROOM_LABEL.lewis,
        x: left + macW + GAP,
        y: yB,
        w: lewisW,
        h: rowB,
        corridorY: corridorBC,
        reachable: reachable.has("lewis"),
      },
      {
        id: "cloud",
        label: ROOM_LABEL.cloud,
        x: left,
        y: yC,
        w: leftW,
        h: rowC,
        corridorY: corridorBC,
        reachable: reachable.has("cloud"),
      },
      {
        id: "you",
        label: ROOM_LABEL.you,
        x: rightX,
        y: MARGIN,
        w: RIGHT_W,
        h: YOU_H,
        corridorY: null,
        reachable: true,
      },
      {
        id: "break",
        label: ROOM_LABEL.break,
        x: rightX,
        y: MARGIN + YOU_H + GAP,
        w: RIGHT_W,
        h: breakH,
        corridorY: null,
        reachable: true,
      },
    ];
    const seats: OfficeSeat[] = [];
    const seatByAgent = new Map<string, OfficeSeat>();
    for (const [roomPlan, room] of [
      [pc, rooms[0]!],
      [mac, rooms[1]!],
      [lewis, rooms[2]!],
      [cloud, rooms[3]!],
    ] as const) {
      const extraTop = roomPlan.machine === "lewis" ? RACK_H : 0;
      const usableW = room.w - PAD * 2;
      const cols = Math.max(1, Math.min(roomPlan.cols, Math.floor(usableW / CELL_W)));
      const offsetX = room.x + PAD + (usableW - cols * CELL_W) / 2;
      const agents = groups[roomPlan.machine];
      for (let index = 0; index < roomPlan.desks; index += 1) {
        const col = index % cols;
        const row = Math.floor(index / cols);
        const seat: OfficeSeat = {
          machine: roomPlan.machine,
          index,
          agent: agents[index] ?? null,
          x: Math.round(offsetX + col * CELL_W + CELL_W / 2),
          y: Math.round(room.y + HEAD + extraTop + row * CELL_H + SEAT_TOP),
        };
        seats.push(seat);
        if (seat.agent !== null) seatByAgent.set(seat.agent, seat);
      }
    }
    const you = rooms[4]!;
    const brk = rooms[5]!;
    const lewisRoom = rooms[2]!;
    const inbox = { x: you.x + you.w - 70, y: you.y + 70 };
    const willSeat = { x: you.x + 106, y: you.y + 112 };
    const breakTable = { x: brk.x + 44, y: brk.y + 150, w: brk.w - 88, h: 40 };
    const queueSlot = (index: number): Point => {
      const perRow = 4;
      const row = Math.floor(index / perRow) % 2;
      const col = index % perRow;
      const extra = index >= perRow * 2 ? 6 : 0;
      return { x: you.x + 46 + col * 64 + extra, y: you.y + you.h - 48 - row * 80 };
    };
    const breakSlot = (index: number): Point => {
      const perSide = Math.max(2, Math.floor((breakTable.w + 24) / 60));
      const side = Math.floor(index / perSide);
      const col = index % perSide;
      const x = breakTable.x + 18 + col * ((breakTable.w - 36) / Math.max(1, perSide - 1));
      const rowY = [breakTable.y - 34, breakTable.y + breakTable.h + 40];
      const y = side < 2 ? rowY[side]! : breakTable.y + breakTable.h + 40 + (side - 1) * 76;
      return { x, y: Math.min(y, brk.y + brk.h - 30) };
    };
    const roomOf = (point: Point) =>
      rooms.find(
        (room) =>
          point.x >= room.x &&
          point.x <= room.x + room.w &&
          point.y >= room.y &&
          point.y <= room.y + room.h,
      ) ?? null;
    return {
      key: `${width}x${height}|${rooms.map((room) => `${room.id}:${room.x},${room.y},${room.w},${room.h},${room.reachable}`).join(";")}|${seats.map((seat) => seat.agent ?? "").join(",")}`,
      width,
      height,
      rooms,
      seats,
      seatByAgent,
      spineX,
      inbox,
      willSeat,
      exit: { x: spineX, y: height - 4 },
      botLoop: [
        { x: left + 40, y: corridorAB },
        { x: spineX, y: corridorAB },
        { x: spineX, y: you.y + you.h / 2 },
        { x: spineX, y: corridorBC },
        { x: spineX, y: corridorBelowC },
        { x: left + 40, y: corridorBelowC },
        { x: left + 40, y: corridorBC },
      ],
      racks: {
        x: lewisRoom.x + PAD,
        y: lewisRoom.y + HEAD - 4,
        w: lewisRoom.w - PAD * 2,
        h: RACK_H - 6,
      },
      breakTable,
      queueSlot,
      breakSlot,
      roomOf,
    };
  };
  return { width, height, build };
}

/** Lays the office out for this many workers per machine, at the width that best fits `aspect`. */
export function layoutOffice(
  groups: OfficeGroups,
  aspect: number,
  reachable: ReadonlySet<WheelhouseMachine> = new Set(["pc", "mac", "lewis", "cloud"]),
): OfficeLayout {
  let best: Candidate | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  const target = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 10;
  for (let width = 1_000; width <= 2_600; width += 64) {
    const next = candidate(width, groups, reachable);
    const score = Math.abs(Math.log(next.width / next.height / target)) + width / 40_000;
    if (score < bestScore) {
      best = next;
      bestScore = score;
    }
  }
  return best!.build();
}

/** Corridors only: out of the room to its corridor, along to the spine, then in to the target. */
export function walkRoute(layout: OfficeLayout, from: Point, to: Point): Point[] {
  const fromRoom = layout.roomOf(from);
  const toRoom = layout.roomOf(to);
  if (fromRoom && toRoom && fromRoom.id === toRoom.id) return [from, to];
  const points: Point[] = [from];
  const outY = fromRoom?.corridorY ?? from.y;
  if (fromRoom?.corridorY != null) points.push({ x: from.x, y: outY });
  points.push({ x: layout.spineX, y: outY });
  const inY = toRoom?.corridorY ?? to.y;
  points.push({ x: layout.spineX, y: inY });
  if (toRoom?.corridorY != null) points.push({ x: to.x, y: inY });
  points.push(to);
  return points.filter(
    (point, index) =>
      index === 0 || point.x !== points[index - 1]!.x || point.y !== points[index - 1]!.y,
  );
}

export function routeLength(points: ReadonlyArray<Point>): number {
  let total = 0;
  for (let index = 1; index < points.length; index += 1)
    total += Math.hypot(
      points[index]!.x - points[index - 1]!.x,
      points[index]!.y - points[index - 1]!.y,
    );
  return total;
}

export function pointAlong(points: ReadonlyArray<Point>, progress: number): Point {
  if (points.length === 1 || progress <= 0) return points[0]!;
  if (progress >= 1) return points[points.length - 1]!;
  let remaining = routeLength(points) * progress;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]!;
    const to = points[index]!;
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (remaining <= length) {
      const k = length === 0 ? 1 : remaining / length;
      return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
    }
    remaining -= length;
  }
  return points[points.length - 1]!;
}
