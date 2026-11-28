import type { MissionWorker, RunState } from "@t3tools/contracts";

import { formatClock, formatCountdown } from "../feed/model";
import {
  CELL_H,
  CELL_W,
  SEAT_TOP,
  WORKER_DY,
  pointAlong,
  routeLength,
  walkRoute,
  type OfficeLayout,
  type Point,
} from "./officeLayout";
import { homePositions, spotFor } from "./officeModel";

export interface OfficePalette {
  readonly floor: string;
  readonly floorDot: string;
  readonly room: string;
  readonly roomCloud: string;
  readonly wall: string;
  readonly desk: string;
  readonly ink: string;
  readonly inkSoft: string;
  readonly inkFaint: string;
  readonly carbon: string;
  readonly carbonWash: string;
  readonly canary: string;
  readonly canaryInk: string;
  readonly red: string;
  readonly green: string;
  readonly graphite: string;
  readonly sheet: string;
  readonly bezel: string;
}

export interface OfficeActor {
  readonly worker: MissionWorker;
  readonly color: string;
  readonly screenKey: string | null;
}

export interface OfficeConfig {
  readonly layout: OfficeLayout;
  readonly palette: OfficePalette;
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly dpr: number;
  readonly font: string;
  readonly reducedMotion: boolean;
}

interface Walk {
  readonly path: ReadonlyArray<Point>;
  readonly start: number;
  readonly duration: number;
}

interface ActorState {
  actor: OfficeActor;
  home: Point;
  walk: Walk | null;
  leaving: boolean;
}

interface Sprite {
  readonly canvas: HTMLCanvasElement | ImageBitmap;
  readonly w: number;
  readonly h: number;
  readonly ax: number;
  readonly ay: number;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const WALK_SPEED = 150;
const WAVE_BEFORE_WALK_S = 1.2;
const THUMB_W = 46;
const THUMB_H = 28;
const SPRITE_CACHE_LIMIT = 600;

const easeInOut = (value: number) =>
  value < 0.5 ? 2 * value * value : 1 - (-2 * value + 2) ** 2 / 2;

function makeCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/**
 * Draws the office. Everything that does not move is painted once into a static layer; every
 * shape that does move is a pre-rendered sprite, so a frame is a few hundred `drawImage` calls.
 */
export class OfficeRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly floorCtx: CanvasRenderingContext2D;
  private config: OfficeConfig | null = null;
  private ratio = 1;
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;
  private staticPainted = false;
  private readonly sprites = new Map<string, Sprite>();
  private readonly thumbs = new Map<string, CanvasImageSource>();
  private readonly actors = new Map<string, ActorState>();
  private order: ReadonlyArray<string> = [];
  private seeded = false;
  hovered: string | null = null;
  selected: string | null = null;
  lastFrameMs = 0;

  constructor(ctx: CanvasRenderingContext2D, floorCtx: CanvasRenderingContext2D) {
    this.ctx = ctx;
    this.floorCtx = floorCtx;
  }

  get configured() {
    return this.config !== null;
  }

  isConfiguredFor(layout: OfficeLayout) {
    return this.config?.layout === layout;
  }

  configure(config: OfficeConfig) {
    const { layout, cssWidth, cssHeight, dpr } = config;
    const prior = this.config;
    if (
      prior &&
      prior.palette === config.palette &&
      prior.cssWidth === cssWidth &&
      prior.cssHeight === cssHeight &&
      prior.dpr === dpr &&
      prior.font === config.font &&
      prior.reducedMotion === config.reducedMotion &&
      prior.layout.key === layout.key
    ) {
      this.config = { ...prior, layout };
      return;
    }
    this.config = config;
    this.scale = Math.min(cssWidth / layout.width, cssHeight / layout.height);
    this.offsetX = (cssWidth - layout.width * this.scale) / 2;
    this.offsetY = (cssHeight - layout.height * this.scale) / 2;
    this.ratio = dpr * this.scale;
    this.sprites.clear();
    this.staticPainted = false;
    this.rehome(0, false);
  }

  get world() {
    return { scale: this.scale, offsetX: this.offsetX, offsetY: this.offsetY };
  }

  setThumbnail(key: string, source: CanvasImageSource) {
    this.thumbs.set(key, source);
  }

  setActors(actors: ReadonlyArray<OfficeActor>, order: ReadonlyArray<string>, t: number) {
    const next = new Set(actors.map((actor) => actor.worker.agent));
    for (const [agent, state] of this.actors) {
      if (next.has(agent) || state.leaving) continue;
      if (state.actor.worker.state === "finished" && this.config && !this.config.reducedMotion) {
        const from = this.positionOf(state, t);
        const path = walkRoute(this.config.layout, from, this.config.layout.exit);
        state.leaving = true;
        state.walk = {
          path,
          start: t,
          duration: Math.min(4, Math.max(1, routeLength(path) / WALK_SPEED)),
        };
      } else this.actors.delete(agent);
    }
    for (const actor of actors) {
      const prior = this.actors.get(actor.worker.agent);
      if (prior) {
        prior.actor = actor;
        if (prior.leaving) {
          prior.leaving = false;
          prior.walk = null;
        }
      } else
        this.actors.set(actor.worker.agent, {
          actor,
          home: { x: 0, y: 0 },
          walk: null,
          leaving: false,
        });
    }
    this.order = order;
    this.rehome(t, true);
    this.seeded = true;
  }

  private rehome(t: number, animate: boolean) {
    const config = this.config;
    if (!config) return;
    const workers = [...this.actors.values()]
      .filter((state) => !state.leaving)
      .map((state) => state.actor.worker);
    const homes = homePositions(config.layout, workers, this.order);
    for (const [agent, state] of this.actors) {
      if (state.leaving) continue;
      const home = homes.get(agent);
      if (!home) continue;
      const moved = state.home.x !== home.x || state.home.y !== home.y;
      if (
        moved &&
        animate &&
        this.seeded &&
        !config.reducedMotion &&
        (state.home.x !== 0 || state.home.y !== 0)
      ) {
        const from = this.positionOf(state, t);
        const seat = config.layout.seatByAgent.get(agent);
        const atDesk =
          seat !== undefined &&
          Math.abs(from.x - seat.x) < 2 &&
          Math.abs(from.y - (seat.y + WORKER_DY)) < 2;
        const delay =
          state.actor.worker.state === "waiting-on-human" && atDesk ? WAVE_BEFORE_WALK_S : 0;
        const path = walkRoute(config.layout, from, home);
        state.walk = {
          path,
          start: t + delay,
          duration: Math.min(3.2, Math.max(0.9, routeLength(path) / WALK_SPEED)),
        };
      } else if (moved || !animate) state.walk = null;
      state.home = home;
    }
  }

  homeOf(agent: string): Point | null {
    return this.actors.get(agent)?.home ?? null;
  }

  private positionOf(state: ActorState, t: number): Point & { walking: boolean; waving: boolean } {
    const walk = state.walk;
    if (!walk) return { ...state.home, walking: false, waving: false };
    if (t < walk.start) return { ...walk.path[0]!, walking: false, waving: true };
    const progress = (t - walk.start) / walk.duration;
    if (progress >= 1) {
      if (!state.leaving) state.walk = null;
      return { ...walk.path[walk.path.length - 1]!, walking: false, waving: false };
    }
    return { ...pointAlong(walk.path, easeInOut(progress)), walking: true, waving: false };
  }

  toWorld(cssX: number, cssY: number): Point {
    return { x: (cssX - this.offsetX) / this.scale, y: (cssY - this.offsetY) / this.scale };
  }

  toCss(point: Point): Point {
    return { x: point.x * this.scale + this.offsetX, y: point.y * this.scale + this.offsetY };
  }

  hitTest(cssX: number, cssY: number, t: number): string | null {
    const point = this.toWorld(cssX, cssY);
    let best: string | null = null;
    let bestDistance = 34;
    for (const [agent, state] of this.actors) {
      if (state.leaving) continue;
      const position = this.positionOf(state, t);
      const distance = Math.hypot(point.x - position.x, point.y - position.y + 8);
      if (distance < bestDistance) {
        best = agent;
        bestDistance = distance;
      }
    }
    if (best) return best;
    const seat = this.config?.layout.seats.find(
      (entry) =>
        entry.agent &&
        Math.abs(point.x - entry.x) <= CELL_W / 2 - 6 &&
        point.y >= entry.y - SEAT_TOP + 6 &&
        point.y <= entry.y - SEAT_TOP + CELL_H - 6,
    );
    return seat?.agent ?? null;
  }

  private sprite(
    key: string,
    w: number,
    h: number,
    ax: number,
    ay: number,
    paint: (ctx: Ctx) => void,
  ): Sprite {
    const cached = this.sprites.get(key);
    if (cached) return cached;
    if (this.sprites.size > SPRITE_CACHE_LIMIT) this.sprites.clear();
    const ratio = this.ratio;
    const canvas = makeCanvas(Math.max(1, Math.ceil(w * ratio)), Math.max(1, Math.ceil(h * ratio)));
    const ctx = canvas.getContext("2d") as Ctx;
    ctx.scale(ratio, ratio);
    ctx.translate(ax, ay);
    paint(ctx);
    const sprite = {
      canvas: "transferToImageBitmap" in canvas ? canvas.transferToImageBitmap() : canvas,
      w,
      h,
      ax,
      ay,
    };
    this.sprites.set(key, sprite);
    return sprite;
  }

  private blit(sprite: Sprite, x: number, y: number) {
    this.ctx.drawImage(sprite.canvas, x - sprite.ax, y - sprite.ay, sprite.w, sprite.h);
  }

  private font(weight: number, size: number) {
    return `${weight} ${size}px ${this.config?.font ?? "system-ui"}`;
  }

  private body(color: string) {
    const palette = this.config!.palette;
    return this.sprite(`body:${color}`, 40, 26, 20, 13, (ctx) => {
      ctx.beginPath();
      ctx.ellipse(0, 0, 17, 10, 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = palette.ink;
      ctx.stroke();
    });
  }

  private head() {
    const palette = this.config!.palette;
    return this.sprite("head", 22, 22, 11, 11, (ctx) => {
      ctx.beginPath();
      ctx.arc(0, 0, 8.5, 0, Math.PI * 2);
      ctx.fillStyle = palette.ink;
      ctx.fill();
    });
  }

  private hand() {
    const palette = this.config!.palette;
    return this.sprite("hand", 10, 10, 5, 5, (ctx) => {
      ctx.beginPath();
      ctx.arc(0, 0, 3.4, 0, Math.PI * 2);
      ctx.fillStyle = palette.sheet;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = palette.ink;
      ctx.stroke();
    });
  }

  private arm(color: string) {
    const palette = this.config!.palette;
    return this.sprite(`arm:${color}`, 12, 36, 6, 33, (ctx) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -24);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -27, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = palette.sheet;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = palette.ink;
      ctx.stroke();
    });
  }

  private bubble(text: string, fill: string, ink: string) {
    const key = `bubble:${text}:${fill}`;
    const cached = this.sprites.get(key);
    if (cached) return cached;
    const palette = this.config!.palette;
    const ctx = this.ctx;
    ctx.font = this.font(600, 11);
    const width = Math.max(22, Math.ceil(ctx.measureText(text).width) + 14);
    return this.sprite(key, width + 4, 30, width / 2 + 2, 27, (target) => {
      roundRect(target, -width / 2, -24, width, 20, 10);
      target.fillStyle = fill;
      target.fill();
      target.lineWidth = 1.2;
      target.strokeStyle = palette.ink;
      target.stroke();
      target.beginPath();
      target.moveTo(-4, -4.6);
      target.lineTo(0, 1.5);
      target.lineTo(4, -4.6);
      target.fillStyle = fill;
      target.fill();
      target.fillStyle = ink;
      target.font = this.font(600, 11);
      target.textAlign = "center";
      target.fillText(text, 0, -10);
    });
  }

  private label(worker: MissionWorker) {
    const palette = this.config!.palette;
    const name = worker.label.slice(0, 18);
    const model = (worker.model ?? "").slice(0, 20);
    return this.sprite(`label:${name}:${model}`, CELL_W - 8, 30, (CELL_W - 8) / 2, 0, (ctx) => {
      ctx.textAlign = "center";
      ctx.font = this.font(600, 11);
      ctx.fillStyle = palette.ink;
      ctx.fillText(name, 0, 11);
      ctx.font = this.font(400, 10);
      ctx.fillStyle = palette.inkSoft;
      ctx.fillText(model, 0, 24);
    });
  }

  private nameplate(worker: MissionWorker) {
    const key = `plate:${worker.label}`;
    const cached = this.sprites.get(key);
    if (cached) return cached;
    const palette = this.config!.palette;
    const ctx = this.ctx;
    ctx.font = this.font(600, 10);
    let name = worker.label;
    while (name.length > 2 && ctx.measureText(name).width > 56) name = name.slice(0, -1);
    if (name !== worker.label) name = `${name.trimEnd()}.`;
    return this.sprite(key, 60, 14, 30, 0, (target) => {
      target.textAlign = "center";
      target.font = this.font(600, 10);
      target.fillStyle = palette.ink;
      target.fillText(name, 0, 11);
    });
  }

  private glyph(text: string, size: number, color: string) {
    return this.sprite(`glyph:${text}:${size}:${color}`, size + 6, size + 6, 3, size + 2, (ctx) => {
      ctx.font = this.font(700, size);
      ctx.fillStyle = color;
      ctx.fillText(text, 0, 0);
    });
  }

  private cloud() {
    const palette = this.config!.palette;
    return this.sprite("cloud", 40, 30, 20, 15, (ctx) => {
      ctx.fillStyle = palette.red;
      for (const [cx, cy, r] of [
        [-8, 2, 8],
        [3, -2, 10],
        [13, 3, 7],
      ] as const) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = palette.sheet;
      ctx.font = this.font(800, 11);
      ctx.textAlign = "center";
      ctx.fillText("!", 3, 6);
    });
  }

  private cup() {
    const palette = this.config!.palette;
    return this.sprite("cup", 16, 16, 8, 8, (ctx) => {
      ctx.beginPath();
      ctx.arc(0, 0, 6, 0, Math.PI * 2);
      ctx.fillStyle = palette.sheet;
      ctx.fill();
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 3.4, 0, Math.PI * 2);
      ctx.fillStyle = palette.inkSoft;
      ctx.fill();
    });
  }

  private stamp() {
    const palette = this.config!.palette;
    return this.sprite("stamp-done", 48, 26, 24, 13, (ctx) => {
      ctx.rotate(-0.12);
      ctx.strokeStyle = palette.green;
      ctx.lineWidth = 2;
      roundRect(ctx, -20, -9, 40, 18, 4);
      ctx.stroke();
      ctx.fillStyle = palette.green;
      ctx.font = this.font(800, 10);
      ctx.textAlign = "center";
      ctx.fillText("DONE", 0, 4);
    });
  }

  private box() {
    const palette = this.config!.palette;
    return this.sprite("box", 26, 20, 13, 10, (ctx) => {
      roundRect(ctx, -11, -7, 22, 15, 2);
      ctx.fillStyle = palette.desk;
      ctx.fill();
      ctx.strokeStyle = palette.inkSoft;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-11, -2);
      ctx.lineTo(11, -2);
      ctx.stroke();
    });
  }

  private lock() {
    const palette = this.config!.palette;
    return this.sprite("lock", 18, 22, 9, 11, (ctx) => {
      ctx.strokeStyle = palette.inkSoft;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, -3, 4.5, Math.PI, 0);
      ctx.stroke();
      roundRect(ctx, -6.5, -3, 13, 10, 2);
      ctx.fillStyle = palette.inkSoft;
      ctx.fill();
    });
  }

  private led(color: string) {
    return this.sprite(`led:${color}`, 4, 2.5, 0, 0, (ctx) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 4, 2.5);
    });
  }

  private scanLine() {
    const palette = this.config!.palette;
    return this.sprite("scan", THUMB_W, 2, 0, 0, (ctx) => {
      ctx.fillStyle = palette.carbonWash;
      ctx.fillRect(0, 0, THUMB_W, 2);
    });
  }

  private waitFrame() {
    const palette = this.config!.palette;
    return this.sprite("wait-frame", THUMB_W + 4, THUMB_H + 4, 2, 2, (ctx) => {
      ctx.strokeStyle = palette.canary;
      ctx.lineWidth = 2;
      ctx.strokeRect(-1, -1, THUMB_W + 2, THUMB_H + 2);
    });
  }

  private lampGlow() {
    const palette = this.config!.palette;
    return this.sprite("lamp-glow", 70, 50, 35, 25, (ctx) => {
      const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 34);
      gradient.addColorStop(0, palette.canary);
      gradient.addColorStop(1, "transparent");
      ctx.globalAlpha = 0.32;
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.ellipse(0, 0, 34, 24, 0, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  private demoPage(key: string) {
    const [, hueText, variantText] = key.split(":");
    const hue = Number(hueText) || 0;
    const variant = Number(variantText) || 0;
    return this.sprite(`page:${key}`, THUMB_W, THUMB_H * 3, 0, 0, (ctx) => {
      ctx.fillStyle = `oklch(0.97 0.012 ${hue})`;
      ctx.fillRect(0, 0, THUMB_W, THUMB_H * 3);
      ctx.fillStyle = `oklch(0.58 0.16 ${hue})`;
      ctx.fillRect(0, 0, THUMB_W, 6);
      for (let row = 0; row < 14; row += 1) {
        const y = 10 + row * 5.5;
        const kind = (row + variant) % 5;
        ctx.fillStyle =
          kind === 0 ? `oklch(0.72 0.12 ${(hue + 40) % 360})` : `oklch(0.6 0.02 ${hue})`;
        ctx.fillRect(
          4,
          y,
          kind === 0 ? 18 : 12 + ((row * 7 + variant * 5) % 26),
          kind === 0 ? 4 : 2,
        );
      }
    });
  }

  private paintStatic() {
    const config = this.config!;
    const { layout, palette, dpr } = config;
    const ctx = this.floorCtx;
    const canvas = ctx.canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = palette.floor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(this.ratio, 0, 0, this.ratio, this.offsetX * dpr, this.offsetY * dpr);
    const dot = palette.floorDot;
    ctx.fillStyle = dot;
    const left = -this.offsetX / this.scale;
    const top = -this.offsetY / this.scale;
    for (let y = Math.floor(top / 24) * 24; y < layout.height - top; y += 24)
      for (let x = Math.floor(left / 24) * 24; x < layout.width - left; x += 24)
        ctx.fillRect(x, y, 1.2, 1.2);
    for (const room of layout.rooms) {
      roundRect(ctx, room.x, room.y, room.w, room.h, 14);
      ctx.fillStyle = room.id === "cloud" ? palette.roomCloud : palette.room;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = palette.wall;
      ctx.setLineDash(room.id === "cloud" ? [7, 6] : []);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = palette.inkSoft;
      ctx.font = this.font(600, 12);
      ctx.fillText(room.label, room.x + 14, room.y + 22);
      if (!room.reachable) {
        ctx.fillStyle = palette.inkFaint;
        ctx.font = this.font(400, 11);
        ctx.fillText(
          "Not linked",
          room.x + 14 + ctx.measureText(room.label).width + 26,
          room.y + 22,
        );
      }
    }
    if (layout.racks) {
      const racks = Math.max(2, Math.floor(layout.racks.w / 64));
      const rackW = (layout.racks.w - (racks - 1) * 10) / racks;
      for (let index = 0; index < racks; index += 1) {
        const rx = layout.racks.x + index * (rackW + 10);
        roundRect(ctx, rx, layout.racks.y, rackW, layout.racks.h, 4);
        ctx.fillStyle = palette.ink;
        ctx.fill();
        ctx.fillStyle = palette.graphite;
        for (let led = 0; led < 4; led += 1)
          ctx.fillRect(rx + 15, layout.racks.y + 6 + led * 6.5, rackW - 22, 2.5);
      }
    }
    for (const seat of layout.seats) this.paintDesk(ctx, seat.x, seat.y, seat.agent !== null);
    const you = layout.rooms.find((room) => room.id === "you")!;
    roundRect(ctx, you.x + 40, you.y + 52, you.w - 80, 46, 6);
    ctx.fillStyle = palette.desk;
    ctx.fill();
    ctx.strokeStyle = palette.wall;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    roundRect(ctx, you.x + 80, you.y + 30, 52, 34, 4);
    ctx.fillStyle = palette.bezel;
    ctx.fill();
    roundRect(ctx, you.x + 83, you.y + 33, 46, 28, 2);
    ctx.fillStyle = palette.sheet;
    ctx.fill();
    ctx.fillStyle = palette.bezel;
    ctx.fillRect(you.x + 103, you.y + 64, 6, 4);
    roundRect(ctx, you.x + 88, you.y + 72, 36, 8, 2);
    ctx.fillStyle = palette.wall;
    ctx.fill();
    ctx.fillStyle = palette.inkSoft;
    ctx.font = this.font(600, 11);
    ctx.fillText("Will", layout.willSeat.x + 20, layout.willSeat.y + 4);
    roundRect(ctx, layout.inbox.x - 20, layout.inbox.y - 14, 40, 26, 4);
    ctx.fillStyle = palette.canary;
    ctx.fill();
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(layout.willSeat.x, layout.willSeat.y, 13, 0, Math.PI * 2);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = palette.wall;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);
    const table = layout.breakTable;
    roundRect(ctx, table.x, table.y, table.w, table.h, 20);
    ctx.fillStyle = palette.desk;
    ctx.fill();
    ctx.strokeStyle = palette.wall;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    const brk = layout.rooms.find((room) => room.id === "break")!;
    roundRect(ctx, brk.x + brk.w - 46, brk.y + brk.h - 52, 30, 38, 5);
    ctx.fillStyle = palette.ink;
    ctx.fill();
    roundRect(ctx, brk.x + brk.w - 39, brk.y + brk.h - 45, 16, 9, 2);
    ctx.fillStyle = palette.graphite;
    ctx.fill();
  }

  private paintDesk(ctx: Ctx, x: number, y: number, occupied: boolean) {
    const palette = this.config!.palette;
    ctx.save();
    ctx.globalAlpha = occupied ? 1 : 0.5;
    roundRect(ctx, x - 48, y - 8, 96, 38, 6);
    ctx.fillStyle = palette.desk;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = palette.wall;
    ctx.stroke();
    roundRect(ctx, x - 26, y - 42, 52, 34, 4);
    ctx.fillStyle = palette.bezel;
    ctx.fill();
    ctx.fillStyle = palette.bezel;
    ctx.fillRect(x - 3, y - 8, 6, 4);
    roundRect(ctx, x - 18, y + 6, 36, 8, 2);
    ctx.fillStyle = palette.wall;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x + 38, y + 2, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = palette.inkFaint;
    ctx.fill();
    ctx.fillStyle = palette.graphite;
    ctx.fillRect(x - 23, y - 39, THUMB_W, THUMB_H);
    ctx.restore();
  }

  draw(t: number, nowMs: number) {
    const config = this.config;
    if (!config) return;
    const started = performance.now();
    const motion = config.reducedMotion ? 0 : t;
    const ctx = this.ctx;
    const { palette, dpr, layout } = config;
    if (!this.staticPainted) {
      this.paintStatic();
      this.staticPainted = true;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(this.ratio, 0, 0, this.ratio, this.offsetX * dpr, this.offsetY * dpr);

    if (layout.racks) {
      const racks = Math.max(2, Math.floor(layout.racks.w / 64));
      const rackW = (layout.racks.w - (racks - 1) * 10) / racks;
      const leds = [this.led(palette.canary), this.led(palette.green), this.led(palette.graphite)];
      for (let index = 0; index < racks; index += 1) {
        const rx = layout.racks.x + index * (rackW + 10);
        for (let led = 0; led < 4; led += 1) {
          const on = config.reducedMotion
            ? led % 3 !== 0
            : Math.sin(motion * (2.4 + led * 0.9) + index * 1.7 + led) > -0.25;
          this.blit(
            on ? leds[led === 0 ? 0 : 1]! : leds[2]!,
            rx + 7,
            layout.racks.y + 6 + led * 6.5,
          );
        }
      }
    }
    const scan = this.scanLine();
    const waitFrame = this.waitFrame();

    const glow = this.lampGlow();
    for (const [agent, state] of this.actors) {
      const seat = layout.seatByAgent.get(agent);
      if (!seat) continue;
      const worker = state.actor.worker;
      const stopped = worker.state === "stopped";
      if (!stopped && !state.leaving) this.blit(glow, seat.x + 38, seat.y + 2);
      const key = state.actor.screenKey;
      const sx = seat.x - 23;
      const sy = seat.y - 39;
      if (!(stopped || state.leaving || key === null)) {
        const live = this.thumbs.get(key);
        if (live) ctx.drawImage(live, sx, sy, THUMB_W, THUMB_H);
        else {
          const page = this.demoPage(key);
          const scroll =
            worker.state === "working" ? (Math.floor(motion * 2) * 3) % (THUMB_H * 2) : 0;
          const sourceScale = page.canvas.height / page.h;
          ctx.drawImage(
            page.canvas,
            0,
            scroll * sourceScale,
            page.canvas.width,
            THUMB_H * sourceScale,
            sx,
            sy,
            THUMB_W,
            THUMB_H,
          );
        }
        if (worker.state === "working" && !config.reducedMotion)
          this.blit(scan, sx, sy + ((motion * 0.8) % 1) * (THUMB_H - 2));
        if (worker.state === "waiting-on-human") this.blit(waitFrame, sx, sy);
      }
      if (agent === this.selected || agent === this.hovered) {
        ctx.save();
        ctx.strokeStyle = agent === this.selected ? palette.carbon : palette.inkFaint;
        ctx.lineWidth = agent === this.selected ? 2 : 1.2;
        ctx.setLineDash([5, 4]);
        roundRect(ctx, seat.x - CELL_W / 2 + 6, seat.y - SEAT_TOP + 4, CELL_W - 12, CELL_H - 8, 10);
        ctx.stroke();
        ctx.restore();
      }
      if (worker.state === "finished" && !state.leaving) {
        this.blit(this.stamp(), seat.x + 26, seat.y + 14);
        this.blit(this.box(), seat.x - 30, seat.y + 4);
      }
      if (worker.state === "blocked") this.blit(this.lock(), seat.x + 22, seat.y - 46);
    }

    let inbox = 0;
    for (const state of this.actors.values())
      if (!state.leaving && state.actor.worker.state === "waiting-on-human")
        inbox += Math.max(1, state.actor.worker.pendingAsks);
    const count = this.glyph(String(inbox), 13, palette.canaryInk);
    this.blit(count, layout.inbox.x - (inbox > 9 ? 8 : 4), layout.inbox.y + 4);

    const head = this.head();
    const hand = this.hand();
    const walkers: Array<[ActorState, Point & { walking: boolean; waving: boolean }]> = [];
    for (const state of this.actors.values()) {
      const position = this.positionOf(state, t);
      if (state.leaving && !state.walk) continue;
      if (position.walking || state.leaving) {
        walkers.push([state, position]);
        continue;
      }
      this.drawWorker(state, position, motion, nowMs, head, hand);
    }
    for (const [state, position] of walkers)
      this.drawWorker(state, position, motion, nowMs, head, hand);
    for (const [agent, state] of this.actors)
      if (state.leaving && state.walk && t > state.walk.start + state.walk.duration)
        this.actors.delete(agent);

    this.drawBot(motion, head);
    this.lastFrameMs = performance.now() - started;
  }

  private drawWorker(
    state: ActorState,
    position: Point & { walking: boolean; waving: boolean },
    t: number,
    nowMs: number,
    head: Sprite,
    hand: Sprite,
  ) {
    const ctx = this.ctx;
    const palette = this.config!.palette;
    const worker = state.actor.worker;
    const { x, y } = position;
    const walking = position.walking;
    const stateName: RunState = worker.state;
    const step = walking ? Math.sin(t * Math.PI * 4) * 2 : 0;
    const standing =
      walking || stateName === "waiting-on-human" || stateName === "rate-limited" || state.leaving;
    const lift = standing ? -6 : 0;
    const slump = stateName === "failed" && !walking ? 3 : 0;
    const bow = stateName === "snoozed" ? 3 : stateName === "failed" ? 2 : 0;
    const dim = stateName === "stopped";
    if (dim) ctx.globalAlpha = 0.5;
    if (stateName === "working" && !walking) {
      const phase = Math.sin(t * Math.PI * 12);
      this.blit(hand, x - 10, y - 16 + phase * 1.6);
      this.blit(hand, x + 10, y - 16 - phase * 1.6);
    }
    if ((stateName === "waiting-on-human" && !walking) || position.waving) {
      const wave = Math.sin(t * Math.PI * 3) * 0.22;
      ctx.save();
      ctx.translate(x + 12, y - 4 + lift);
      ctx.rotate(-0.35 + wave);
      this.blit(this.arm(state.actor.color), 0, 0);
      ctx.restore();
    }
    this.blit(this.body(state.actor.color), x, y + 4 + lift + slump + step * 0.3);
    this.blit(head, x, y - 6 + lift + slump + bow + step * 0.2);
    if (dim) ctx.globalAlpha = 1;
    if (walking && !state.leaving) return;
    switch (stateName) {
      case "waiting-on-human":
        this.blit(this.bubble("?", palette.canary, palette.canaryInk), x + 26, y - 8 + lift);
        break;
      case "snoozed": {
        for (let index = 0; index < 3; index += 1) {
          const phase = this.config!.reducedMotion ? index / 3 : (t * 0.45 + index / 3) % 1;
          ctx.globalAlpha = this.config!.reducedMotion ? 0.8 : Math.sin(phase * Math.PI);
          this.blit(
            this.glyph("z", 10 + index * 2, palette.inkSoft),
            x + 12 + phase * 8,
            y - 18 - phase * 22,
          );
        }
        ctx.globalAlpha = 1;
        if (worker.resumesAt)
          this.blit(
            this.bubble(formatClock(worker.resumesAt), palette.sheet, palette.inkSoft),
            x - 44,
            y + 4,
          );
        break;
      }
      case "rate-limited": {
        this.blit(this.cup(), x + 20, y - 18 + lift);
        ctx.strokeStyle = palette.inkFaint;
        ctx.lineWidth = 1.2;
        for (let curl = 0; curl < 2; curl += 1) {
          const sway = Math.sin(t * 2 + curl) * 2;
          ctx.beginPath();
          ctx.moveTo(x + 18 + curl * 4, y - 26 + lift);
          ctx.quadraticCurveTo(
            x + 14 + curl * 4 + sway,
            y - 32 + lift,
            x + 18 + curl * 4,
            y - 38 + lift,
          );
          ctx.stroke();
        }
        if (worker.resumesAt)
          this.blit(
            this.bubble(
              formatCountdown(Date.parse(worker.resumesAt) - nowMs),
              palette.sheet,
              palette.ink,
            ),
            x,
            y - 44 + lift,
          );
        break;
      }
      case "failed": {
        const drift = this.config!.reducedMotion ? 0 : Math.sin(t * 1.4) * 2;
        this.blit(this.cloud(), x + 38 + drift, y - 12);
        break;
      }
      default:
        break;
    }
    if (walking || state.leaving) return;
    const away = stateName === "waiting-on-human" || stateName === "rate-limited";
    this.blit(away ? this.nameplate(worker) : this.label(worker), x, y + 18);
  }

  private drawBot(t: number, head: Sprite) {
    const config = this.config!;
    const palette = config.palette;
    const loop = config.layout.botLoop;
    const closed = [...loop, loop[0]!];
    const length = routeLength(closed);
    const progress = config.reducedMotion ? 0.12 : ((t * 52) % length) / length;
    const { x, y } = pointAlong(closed, progress);
    const step = config.reducedMotion ? 0 : Math.sin(t * Math.PI * 4) * 2;
    this.blit(this.body(palette.carbon), x, y + 4 + step * 0.3);
    this.blit(head, x, y - 6);
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y - 21);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = palette.canary;
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1.2;
    ctx.fillRect(-4, -4, 8, 8);
    ctx.strokeRect(-4, -4, 8, 8);
    ctx.restore();
    this.blit(
      this.sprite("bot-label", 60, 16, 0, 8, (target) => {
        target.font = this.font(600, 11);
        target.fillStyle = palette.carbon;
        target.fillText("Keystone", 0, 4);
      }),
      x + 21,
      y,
    );
  }

  spritesCached() {
    return this.sprites.size;
  }

  workersDrawn(): string[] {
    return [...this.actors.entries()].filter(([, state]) => !state.leaving).map(([agent]) => agent);
  }

  stateOf(agent: string): RunState | null {
    return this.actors.get(agent)?.actor.worker.state ?? null;
  }

  spotOf(agent: string) {
    const state = this.actors.get(agent);
    return state ? spotFor(state.actor.worker) : null;
  }
}
