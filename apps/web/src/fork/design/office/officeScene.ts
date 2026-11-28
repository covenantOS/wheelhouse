export type WorkerState =
  | "working"
  | "waiting"
  | "snoozed"
  | "rateLimited"
  | "finished"
  | "failed"
  | "stopped";

export type RoomId = "pc" | "lewis" | "mac" | "cloud";

export interface OfficeWorker {
  readonly id: string;
  readonly name: string;
  readonly model: string;
  readonly room: RoomId;
  readonly seat: number;
  readonly state: WorkerState;
  readonly color: string;
  readonly screen: string;
  readonly task: string;
  readonly wakeLabel?: string;
  readonly backInSeconds?: number;
  readonly walkStart?: number;
  readonly parentId?: string;
}

export interface OfficePalette {
  readonly floor: string;
  readonly room: string;
  readonly wall: string;
  readonly desk: string;
  readonly ink: string;
  readonly inkSoft: string;
  readonly inkFaint: string;
  readonly carbon: string;
  readonly canary: string;
  readonly canaryInk: string;
  readonly red: string;
  readonly green: string;
  readonly graphite: string;
  readonly sheet: string;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const OFFICE_SIZE = { w: 1000, h: 600 } as const;

const ROOMS: Record<RoomId | "you" | "break", Rect & { readonly label: string }> = {
  pc: { x: 24, y: 48, w: 452, h: 312, label: "PC" },
  you: { x: 500, y: 48, w: 210, h: 150, label: "Your desk" },
  mac: { x: 500, y: 214, w: 210, h: 146, label: "Mac" },
  lewis: { x: 734, y: 48, w: 242, h: 312, label: "Lewis" },
  cloud: { x: 24, y: 384, w: 600, h: 192, label: "Cloud" },
  break: { x: 648, y: 384, w: 328, h: 192, label: "Break room" },
};

const SEATS: Record<RoomId, readonly { readonly x: number; readonly y: number }[]> = {
  pc: [
    { x: 92, y: 130 },
    { x: 232, y: 130 },
    { x: 372, y: 130 },
    { x: 92, y: 270 },
    { x: 232, y: 270 },
    { x: 372, y: 270 },
  ],
  mac: [{ x: 605, y: 300 }],
  lewis: [
    { x: 800, y: 270 },
    { x: 912, y: 270 },
  ],
  cloud: [
    { x: 104, y: 480 },
    { x: 244, y: 480 },
    { x: 384, y: 480 },
    { x: 524, y: 480 },
  ],
};

export const YOUR_INBOX = { x: 650, y: 118 } as const;
const BREAK_SEATS = [
  { x: 760, y: 500 },
  { x: 850, y: 500 },
] as const;
const WALK_SECONDS = 2.4;
const AISLE_Y = 206;

export function seatPosition(worker: OfficeWorker) {
  const seats = SEATS[worker.room];
  const seat = seats[worker.seat % seats.length];
  if (!seat) throw new Error(`No seat ${worker.seat} in ${worker.room}`);
  return seat;
}

const ease = (value: number) => (value < 0.5 ? 2 * value * value : 1 - (-2 * value + 2) ** 2 / 2);
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export function workerPosition(worker: OfficeWorker, t: number, breakIndex = 0) {
  const seat = seatPosition(worker);
  if (worker.state === "rateLimited") {
    const spot = BREAK_SEATS[breakIndex % BREAK_SEATS.length] ?? BREAK_SEATS[0];
    return { x: spot.x, y: spot.y, walking: false };
  }
  if (worker.state === "waiting" && worker.walkStart !== undefined) {
    const progress = ease(clamp01((t - worker.walkStart) / WALK_SECONDS));
    const points = [
      { x: seat.x, y: seat.y + 28 },
      { x: seat.x + 56, y: seat.y + 28 },
      { x: seat.x + 56, y: AISLE_Y },
      { x: ROOMS.you.x - 12, y: AISLE_Y },
      { x: ROOMS.you.x - 12, y: YOUR_INBOX.y + 40 },
      { x: YOUR_INBOX.x - 44, y: YOUR_INBOX.y + 40 },
    ];
    const lengths = points
      .slice(1)
      .map((point, index) => Math.hypot(point.x - points[index]!.x, point.y - points[index]!.y));
    const total = lengths.reduce((sum, length) => sum + length, 0);
    let remaining = progress * total;
    for (const [index, length] of lengths.entries()) {
      const from = points[index]!;
      const to = points[index + 1]!;
      if (remaining <= length || index === lengths.length - 1) {
        const k = length === 0 ? 1 : Math.min(1, remaining / length);
        return {
          x: from.x + (to.x - from.x) * k,
          y: from.y + (to.y - from.y) * k,
          walking: progress > 0 && progress < 1,
        };
      }
      remaining -= length;
    }
  }
  return { x: seat.x, y: seat.y + 28, walking: false };
}

export function waitingCount(workers: readonly OfficeWorker[]) {
  return workers.filter((worker) => worker.state === "waiting").length;
}

export function stateLabel(worker: OfficeWorker, t = 0): string {
  switch (worker.state) {
    case "working":
      return "Working";
    case "waiting":
      return "Waiting on you";
    case "snoozed":
      return worker.wakeLabel ? `Snoozed until ${worker.wakeLabel}` : "Snoozed";
    case "rateLimited": {
      const left = Math.max(0, Math.ceil((worker.backInSeconds ?? 0) - t));
      return `Rate limited, back in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    }
    case "finished":
      return "Finished";
    case "failed":
      return "Failed";
    case "stopped":
      return "Stopped";
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawRoom(
  ctx: CanvasRenderingContext2D,
  palette: OfficePalette,
  room: Rect & { label: string },
  dashed: boolean,
) {
  roundRect(ctx, room.x, room.y, room.w, room.h, 14);
  ctx.fillStyle = palette.room;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = palette.wall;
  ctx.setLineDash(dashed ? [7, 6] : []);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = palette.inkFaint;
  ctx.font = `600 12px ${fontFamily}`;
  ctx.fillText(room.label, room.x + 14, room.y + 22);
}

function drawDesk(
  ctx: CanvasRenderingContext2D,
  palette: OfficePalette,
  x: number,
  y: number,
  screen: string,
  lit: boolean,
  t: number,
  scan: boolean,
) {
  ctx.save();
  ctx.globalAlpha = lit ? 1 : 0.45;
  roundRect(ctx, x - 46, y - 8, 92, 40, 6);
  ctx.fillStyle = palette.desk;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = palette.wall;
  ctx.stroke();
  roundRect(ctx, x - 26, y - 40, 52, 34, 4);
  ctx.fillStyle = palette.ink;
  ctx.fill();
  roundRect(ctx, x - 23, y - 37, 46, 28, 2);
  ctx.fillStyle = lit ? screen : palette.graphite;
  ctx.fill();
  if (lit) {
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.fillRect(x - 19, y - 33, 22, 3);
    ctx.fillRect(x - 19, y - 27, 32, 2);
    ctx.fillRect(x - 19, y - 22, 26, 2);
    if (scan) {
      const scanY = y - 37 + ((t * 0.8) % 1) * 28;
      ctx.fillStyle = "rgba(255,255,255,0.35)";
      ctx.fillRect(x - 23, scanY, 46, 2);
    }
  }
  ctx.fillStyle = palette.ink;
  ctx.fillRect(x - 3, y - 6, 6, 4);
  roundRect(ctx, x - 18, y + 6, 36, 8, 2);
  ctx.fillStyle = palette.wall;
  ctx.fill();
  ctx.restore();
}

function drawPerson(
  ctx: CanvasRenderingContext2D,
  palette: OfficePalette,
  worker: OfficeWorker,
  x: number,
  y: number,
  t: number,
  pose: {
    standing?: boolean;
    slump?: number;
    bow?: number;
    handUp?: boolean;
    typing?: boolean;
    walking?: boolean;
  },
) {
  const lift = pose.standing ? -6 : 0;
  const step = pose.walking ? Math.sin(t * Math.PI * 4) * 2 : 0;
  const slump = pose.slump ?? 0;
  ctx.save();
  ctx.translate(x, y + lift + slump);
  if (pose.typing) {
    const phase = Math.sin(t * Math.PI * 12);
    ctx.fillStyle = palette.desk;
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1.2;
    for (const [hx, offset] of [
      [-10, phase],
      [10, -phase],
    ] as const) {
      ctx.beginPath();
      ctx.arc(hx, -16 + offset * 1.6, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  if (pose.handUp) {
    const wave = Math.sin(t * Math.PI * 3) * 0.22;
    ctx.save();
    ctx.translate(12, -4);
    ctx.rotate(-0.35 + wave);
    ctx.strokeStyle = worker.color;
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -24);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, -27, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = palette.desk;
    ctx.fill();
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.ellipse(0, 4 + step * 0.3, 17, 10, 0, 0, Math.PI * 2);
  ctx.fillStyle = worker.color;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = palette.ink;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, -6 + (pose.bow ?? 0) + step * 0.2, 8.5, 0, Math.PI * 2);
  ctx.fillStyle = palette.ink;
  ctx.fill();
  ctx.restore();
}

function drawBubble(
  ctx: CanvasRenderingContext2D,
  palette: OfficePalette,
  x: number,
  y: number,
  text: string,
  fill: string,
  ink: string,
  scale = 1,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.font = `600 11px ${fontFamily}`;
  const width = Math.max(22, ctx.measureText(text).width + 14);
  roundRect(ctx, -width / 2, -22, width, 20, 10);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = palette.ink;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-4, -2.5);
  ctx.lineTo(0, 4);
  ctx.lineTo(4, -2.5);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.textAlign = "center";
  ctx.fillText(text, 0, -8);
  ctx.restore();
}

function drawStampMark(
  ctx: CanvasRenderingContext2D,
  palette: OfficePalette,
  x: number,
  y: number,
  label: string,
  color: string,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.12);
  ctx.globalAlpha = 0.9;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.font = `800 10px ${fontFamily}`;
  const width = ctx.measureText(label).width + 12;
  roundRect(ctx, -width / 2, -9, width, 18, 4);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.fillText(label, 0, 4);
  ctx.restore();
  void palette;
}

function drawLabel(
  ctx: CanvasRenderingContext2D,
  palette: OfficePalette,
  worker: OfficeWorker,
  x: number,
  y: number,
) {
  ctx.save();
  ctx.textAlign = "center";
  ctx.font = `600 11px ${fontFamily}`;
  ctx.fillStyle = palette.ink;
  ctx.fillText(worker.name, x, y + 30);
  ctx.font = `400 10px ${fontFamily}`;
  ctx.fillStyle = palette.inkSoft;
  ctx.fillText(worker.model, x, y + 43);
  ctx.restore();
}

export interface DrawOptions {
  readonly reducedMotion?: boolean;
  readonly fontFamily?: string;
}

let fontFamily = "system-ui, sans-serif";

export function drawOffice(
  ctx: CanvasRenderingContext2D,
  workers: readonly OfficeWorker[],
  palette: OfficePalette,
  rawT: number,
  options: DrawOptions = {},
) {
  const t = options.reducedMotion ? 0 : rawT;
  fontFamily = options.fontFamily ?? fontFamily;
  ctx.clearRect(0, 0, OFFICE_SIZE.w, OFFICE_SIZE.h);
  ctx.fillStyle = palette.floor;
  ctx.fillRect(0, 0, OFFICE_SIZE.w, OFFICE_SIZE.h);
  for (const [id, room] of Object.entries(ROOMS)) drawRoom(ctx, palette, room, id === "cloud");

  const lewis = ROOMS.lewis;
  for (let rack = 0; rack < 3; rack += 1) {
    const rx = lewis.x + 22 + rack * 72;
    roundRect(ctx, rx, lewis.y + 40, 52, 120, 5);
    ctx.fillStyle = palette.ink;
    ctx.fill();
    for (let led = 0; led < 8; led += 1) {
      const on = options.reducedMotion
        ? led % 3 !== 0
        : Math.sin(t * (3 + led) + rack * 2 + led) > -0.2;
      ctx.fillStyle = on ? (led % 4 === 0 ? palette.canary : palette.green) : palette.graphite;
      ctx.fillRect(rx + 8, lewis.y + 52 + led * 13, 5, 3);
      ctx.fillStyle = palette.graphite;
      ctx.fillRect(rx + 18, lewis.y + 52 + led * 13, 26, 3);
    }
  }

  const you = ROOMS.you;
  roundRect(ctx, you.x + 46, you.y + 52, 118, 44, 6);
  ctx.fillStyle = palette.desk;
  ctx.fill();
  ctx.strokeStyle = palette.wall;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  roundRect(ctx, YOUR_INBOX.x - 12, YOUR_INBOX.y - 14, 34, 24, 4);
  ctx.fillStyle = palette.canary;
  ctx.fill();
  ctx.strokeStyle = palette.ink;
  ctx.stroke();
  const inbox = waitingCount(workers);
  ctx.fillStyle = palette.canaryInk;
  ctx.font = `700 12px ${fontFamily}`;
  ctx.textAlign = "center";
  ctx.fillText(String(inbox), YOUR_INBOX.x + 5, YOUR_INBOX.y + 3);
  ctx.textAlign = "start";
  ctx.beginPath();
  ctx.arc(you.x + 105, you.y + 120, 13, 0, Math.PI * 2);
  ctx.strokeStyle = palette.wall;
  ctx.lineWidth = 2;
  ctx.setLineDash([4, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  const brk = ROOMS.break;
  ctx.beginPath();
  ctx.ellipse(brk.x + 158, brk.y + 116, 70, 30, 0, 0, Math.PI * 2);
  ctx.fillStyle = palette.desk;
  ctx.fill();
  ctx.strokeStyle = palette.wall;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  for (const worker of workers) {
    if (worker.state === "rateLimited") continue;
    const seat = seatPosition(worker);
    const lit = worker.state !== "stopped";
    drawDesk(ctx, palette, seat.x, seat.y, worker.screen, lit, t, worker.state === "working");
  }

  let breakIndex = 0;
  for (const worker of workers) {
    const position = workerPosition(worker, t, worker.state === "rateLimited" ? breakIndex++ : 0);
    const { x, y } = position;
    switch (worker.state) {
      case "working":
        drawPerson(ctx, palette, worker, x, y, t, { typing: true });
        break;
      case "waiting":
        drawPerson(ctx, palette, worker, x, y, t, {
          standing: true,
          handUp: !position.walking,
          walking: position.walking,
        });
        drawBubble(ctx, palette, x + 26, y - 6, "?", palette.canary, palette.canaryInk);
        break;
      case "snoozed": {
        drawPerson(ctx, palette, worker, x, y, t, { bow: 3 });
        for (let index = 0; index < 3; index += 1) {
          const phase = options.reducedMotion ? index / 3 : (t * 0.45 + index / 3) % 1;
          ctx.save();
          ctx.globalAlpha = Math.sin(phase * Math.PI);
          ctx.fillStyle = palette.inkSoft;
          ctx.font = `700 ${10 + index * 2}px ${fontFamily}`;
          ctx.fillText("z", x + 12 + phase * 8, y - 18 - phase * 22);
          ctx.restore();
        }
        if (worker.wakeLabel)
          drawBubble(
            ctx,
            palette,
            x - 52,
            y + 2,
            worker.wakeLabel,
            palette.sheet,
            palette.inkSoft,
            0.92,
          );
        break;
      }
      case "rateLimited": {
        drawPerson(ctx, palette, worker, x, y, t, {});
        ctx.beginPath();
        ctx.arc(x + 20, y - 18, 6, 0, Math.PI * 2);
        ctx.fillStyle = palette.sheet;
        ctx.fill();
        ctx.strokeStyle = palette.ink;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.strokeStyle = palette.inkFaint;
        for (let curl = 0; curl < 2; curl += 1) {
          ctx.beginPath();
          const sway = Math.sin(t * 2 + curl) * 2;
          ctx.moveTo(x + 18 + curl * 4, y - 26);
          ctx.quadraticCurveTo(x + 14 + curl * 4 + sway, y - 32, x + 18 + curl * 4, y - 38);
          ctx.stroke();
        }
        const left = Math.max(0, Math.ceil((worker.backInSeconds ?? 0) - t));
        drawBubble(
          ctx,
          palette,
          x,
          y - 44,
          `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`,
          palette.sheet,
          palette.ink,
          0.92,
        );
        break;
      }
      case "finished": {
        drawPerson(ctx, palette, worker, x, y, t, {});
        const seat = seatPosition(worker);
        drawStampMark(ctx, palette, seat.x + 26, seat.y + 14, "DONE", palette.green);
        break;
      }
      case "failed": {
        drawPerson(ctx, palette, worker, x, y, t, { slump: 3, bow: 2 });
        const drift = Math.sin(t * 1.4) * 2;
        ctx.save();
        ctx.fillStyle = palette.red;
        ctx.globalAlpha = 0.9;
        for (const [cx, cy, r] of [
          [-8, 0, 8],
          [3, -4, 10],
          [13, 1, 7],
        ] as const) {
          ctx.beginPath();
          ctx.arc(x + 36 + cx + drift, y - 10 + cy, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = "#fff";
        ctx.font = `800 11px ${fontFamily}`;
        ctx.textAlign = "center";
        ctx.fillText("!", x + 39 + drift, y - 8);
        ctx.restore();
        break;
      }
      case "stopped":
        ctx.save();
        ctx.globalAlpha = 0.5;
        drawPerson(ctx, palette, worker, x, y, t, {});
        ctx.restore();
        break;
    }
    if (!position.walking) drawLabel(ctx, palette, worker, x, y);
  }

  const botPath = [
    { x: 160, y: 372 },
    { x: 480, y: 372 },
    { x: 720, y: 372 },
    { x: 720, y: 210 },
    { x: 480, y: 210 },
  ];
  const loop = 14;
  const progress = ((t % loop) / loop) * botPath.length;
  const from = botPath[Math.floor(progress) % botPath.length] ?? botPath[0]!;
  const to = botPath[(Math.floor(progress) + 1) % botPath.length] ?? botPath[0]!;
  const segment = ease(progress % 1);
  const bx = from.x + (to.x - from.x) * segment;
  const by = from.y + (to.y - from.y) * segment;
  drawPerson(
    ctx,
    palette,
    {
      id: "bot",
      name: "Keystone",
      model: "",
      room: "pc",
      seat: 0,
      state: "working",
      color: palette.carbon,
      screen: "",
      task: "",
    },
    bx,
    by,
    t,
    { walking: !options.reducedMotion },
  );
  ctx.save();
  ctx.translate(bx, by - 22);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = palette.canary;
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 1.2;
  ctx.fillRect(-4, -4, 8, 8);
  ctx.strokeRect(-4, -4, 8, 8);
  ctx.restore();
  ctx.save();
  ctx.textAlign = "center";
  ctx.font = `600 11px ${fontFamily}`;
  ctx.fillStyle = palette.carbon;
  ctx.fillText("Keystone", bx, by + 30);
  ctx.restore();
}
