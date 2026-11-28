/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import type { MissionWorker, WheelhouseMachine } from "@t3tools/contracts";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";

import { prefersReducedMotion } from "../../design/motion";
import { identityColor } from "../feed/identity";
import type { MissionFeedView } from "../feed/feedSchema";
import {
  MACHINE_LABEL,
  cacheVerdict,
  formatCost,
  formatPercent,
  measuredHitRate,
  runCeiling,
  runOf,
  stateLabel,
  usageCeiling,
} from "../feed/model";
import { layoutOffice, type OfficeGroups, type OfficeLayout, type Point } from "./officeLayout";
import { groupsKey, homePositions, planSeats, readingOrder } from "./officeModel";
import { OfficeRenderer, type OfficePalette } from "./officeRenderer";

const PALETTE_TOKENS: Record<Exclude<keyof OfficePalette, "bezel">, string> = {
  floor: "--wh-paper",
  floorDot: "--wh-rule-strong",
  room: "--wh-frame",
  roomCloud: "--wh-well",
  wall: "--wh-rule-strong",
  desk: "--wh-sheet",
  ink: "--wh-ink",
  inkSoft: "--wh-ink-soft",
  inkFaint: "--wh-ink-faint",
  carbon: "--wh-carbon",
  carbonWash: "--wh-carbon-wash",
  canary: "--wh-canary",
  canaryInk: "--wh-canary-ink",
  red: "--wh-stamp-red",
  green: "--wh-stamp-green",
  graphite: "--wh-graphite",
  sheet: "--wh-sheet",
};

function relativeLightness(color: string): number {
  const match = color.match(/[\d.]+/g);
  if (!match) return 1;
  if (color.startsWith("oklch")) return Number(match[0]);
  const [r = 255, g = 255, b = 255] = match.map(Number);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function readOfficePalette(element: HTMLElement): OfficePalette {
  const probe = document.createElement("span");
  element.append(probe);
  const read = (token: string) => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color;
  };
  const entries = Object.entries(PALETTE_TOKENS).map(([key, token]) => [key, read(token)] as const);
  const bezel = relativeLightness(read("--wh-sheet")) < 0.5 ? read("--wh-paper") : read("--wh-ink");
  probe.remove();
  return { ...(Object.fromEntries(entries) as Omit<OfficePalette, "bezel">), bezel };
}

export interface OfficeStageProps {
  readonly view: MissionFeedView;
  readonly workers: ReadonlyArray<MissionWorker>;
  readonly now: number;
  readonly selected: string | null;
  readonly onSelect: (agent: string | null) => void;
  readonly frozenAt?: number;
  readonly onFrame?: (renderer: OfficeRenderer) => void;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

function cssPoint(layout: OfficeLayout, size: Size, point: Point): Point {
  const scale = Math.min(size.width / layout.width, size.height / layout.height);
  return {
    x: point.x * scale + (size.width - layout.width * scale) / 2,
    y: point.y * scale + (size.height - layout.height * scale) / 2,
  };
}

function describe(worker: MissionWorker, now: number) {
  return [
    worker.label,
    worker.model,
    MACHINE_LABEL[worker.machine],
    stateLabel(worker, now),
    worker.step,
  ]
    .filter(Boolean)
    .join(", ");
}

export function OfficeStage({
  view,
  workers,
  now,
  selected,
  onSelect,
  frozenAt,
  onFrame,
}: OfficeStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<OfficeRenderer | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [hover, setHover] = useState<{ agent: string; x: number; y: number } | null>(null);
  const [palette, setPalette] = useState<OfficePalette | null>(null);
  const [seating, setSeating] = useState(() => ({ workers, plan: planSeats(null, workers) }));
  let groups: OfficeGroups = seating.plan;
  if (seating.workers !== workers) {
    const next = planSeats(seating.plan, workers);
    groups = groupsKey(next) === groupsKey(seating.plan) ? seating.plan : next;
    setSeating({ workers, plan: groups });
  }
  const reachableKey = view.snapshot.peersReachable.join(",");
  const layout = layoutOffice(
    groups,
    size.height > 0 ? size.width / size.height : 1.6,
    new Set(reachableKey.split(",").filter(Boolean) as WheelhouseMachine[]),
  );
  const order = readingOrder(groups);
  const homes = homePositions(layout, workers, order);
  const byAgent = new Map(workers.map((worker) => [worker.agent, worker]));

  const clock = useStableCallback(() => frozenAt ?? performance.now() / 1000);
  const paint = useStableCallback((t: number) => {
    const renderer = rendererRef.current;
    const canvas = canvasRef.current;
    if (!renderer || !canvas || !renderer.configured) return;
    renderer.draw(t, frozenAt === undefined ? Date.now() : now);
    canvas.dataset.paintedAt = t.toFixed(2);
    onFrame?.(renderer);
  });
  const paintStill = useStableCallback(() => {
    if (frozenAt !== undefined) paint(frozenAt);
    else if (prefersReducedMotion()) paint(0);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the stage's box and the theme's colors so the canvas matches them
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    setPalette(readOfficePalette(stage));
    const stopResize = observeResize(stage, (entries) => {
      const entry = entries.at(-1);
      if (!entry) return;
      setSize({
        width: Math.round(entry.contentRect.width),
        height: Math.round(entry.contentRect.height),
      });
    });
    const onTheme = () => setPalette(readOfficePalette(stage));
    const theme = new MutationObserver(onTheme);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", onTheme);
    return () => {
      stopResize();
      theme.disconnect();
      media.removeEventListener("change", onTheme);
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sizes both canvases and configures the renderer when the box, layout or colors change
  useEffect(() => {
    const canvas = canvasRef.current;
    const floor = stageRef.current?.querySelector<HTMLCanvasElement>(".wh-office-floor");
    if (!canvas || !floor || !palette || size.width === 0 || size.height === 0) return;
    const context = canvas.getContext("2d");
    const floorContext = floor.getContext("2d", { alpha: false });
    if (!context || !floorContext) return;
    const dpr = window.devicePixelRatio || 1;
    for (const layer of [canvas, floor]) {
      const width = Math.round(size.width * dpr);
      const height = Math.round(size.height * dpr);
      if (layer.width !== width) layer.width = width;
      if (layer.height !== height) layer.height = height;
    }
    const renderer = (rendererRef.current ??= new OfficeRenderer(context, floorContext));
    renderer.configure({
      layout,
      palette,
      cssWidth: size.width,
      cssHeight: size.height,
      dpr,
      font: getComputedStyle(canvas).fontFamily,
      reducedMotion: prefersReducedMotion(),
    });
  }, [layout, palette, size.width, size.height]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the latest workers to the renderer, which animates the change itself
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer?.isConfiguredFor(layout)) return;
    renderer.setActors(
      workers.map((worker) => ({
        worker,
        color: identityColor(worker),
        screenKey: worker.thumbnailPath,
      })),
      order,
      clock(),
    );
    paintStill();
  }, [workers, order, layout, clock, paintStill]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors selection into the canvas highlight
  useEffect(() => {
    if (!rendererRef.current) return;
    rendererRef.current.selected = selected;
    paintStill();
  }, [selected, paintStill]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- repaints the still frame when the frozen time changes
  useEffect(() => {
    if (frozenAt !== undefined) paint(frozenAt);
  }, [frozenAt, paint]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the 30 fps draw loop only while the office is on screen
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || frozenAt !== undefined || prefersReducedMotion()) return;
    let visible = true;
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
    });
    observer.observe(canvas);
    let last = 0;
    let frame = requestAnimationFrame(function tick(time) {
      frame = requestAnimationFrame(tick);
      if (!visible || document.visibilityState !== "visible") return;
      if (time - last < 1000 / 30 - 1) return;
      last = time;
      paint(time / 1000);
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [frozenAt, paint]);

  const pointAt = (event: PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    const point = pointAt(event);
    const agent = renderer.hitTest(point.x, point.y, clock());
    renderer.hovered = agent;
    event.currentTarget.style.cursor = agent ? "pointer" : "default";
    setHover(agent ? { agent, x: point.x, y: point.y } : null);
  };

  const onClick = (event: PointerEvent<HTMLCanvasElement>) => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    const point = pointAt(event);
    onSelect(renderer.hitTest(point.x, point.y, clock()));
  };

  const onListKey = (event: KeyboardEvent<HTMLOListElement>) => {
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-agent]"),
    ];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const move = (next: number) => {
      event.preventDefault();
      buttons[(next + buttons.length) % buttons.length]?.focus();
    };
    if (event.key === "ArrowRight" || event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(buttons.length - 1);
    else if (event.key === "Escape") onSelect(null);
  };

  const hovered = hover ? byAgent.get(hover.agent) : undefined;
  const focusIndex = Math.max(0, selected ? order.indexOf(selected) : 0);

  return (
    <div className="wh-office" ref={stageRef}>
      <canvas className="wh-office-canvas wh-office-floor" aria-hidden="true" />
      <canvas
        ref={canvasRef}
        className="wh-office-canvas"
        aria-hidden="true"
        data-workers={workers.length}
        onPointerMove={onPointerMove}
        onPointerLeave={() => {
          if (rendererRef.current) rendererRef.current.hovered = null;
          setHover(null);
        }}
        onPointerUp={onClick}
      />
      {size.width > 0 ? (
        <ol className="wh-office-roster" aria-label="Workers in the office" onKeyDown={onListKey}>
          {order.map((agent, index) => {
            const worker = byAgent.get(agent);
            const home = homes.get(agent);
            if (!worker || !home) return null;
            const point = cssPoint(layout, size, home);
            const scale = Math.min(size.width / layout.width, size.height / layout.height);
            return (
              <li key={agent}>
                <button
                  type="button"
                  data-agent={agent}
                  data-state={worker.state}
                  tabIndex={index === focusIndex ? 0 : -1}
                  aria-label={describe(worker, now)}
                  aria-pressed={agent === selected}
                  className="wh-office-hit"
                  style={{
                    transform: `translate(${point.x - 34 * scale}px, ${point.y - 44 * scale}px)`,
                    width: 68 * scale,
                    height: 76 * scale,
                  }}
                  onFocus={() => setHover({ agent, x: point.x, y: point.y - 40 * scale })}
                  onBlur={() => setHover(null)}
                  onClick={() => onSelect(agent)}
                />
              </li>
            );
          })}
        </ol>
      ) : null}
      {hovered && hover ? (
        <OfficeHoverCard
          view={view}
          worker={hovered}
          now={now}
          x={hover.x}
          y={hover.y}
          stage={size}
        />
      ) : null}
    </div>
  );
}

function OfficeHoverCard({
  view,
  worker,
  now,
  x,
  y,
  stage,
}: {
  readonly view: MissionFeedView;
  readonly worker: MissionWorker;
  readonly now: number;
  readonly x: number;
  readonly y: number;
  readonly stage: Size;
}) {
  const run = runOf(view, worker);
  const measured = measuredHitRate(worker.usage);
  const ceiling = (run ? runCeiling(run) : null) ?? usageCeiling(worker.usage);
  const verdict = cacheVerdict(measured, ceiling, run?.preludeChanged ?? false);
  const left = Math.min(Math.max(12, x + 16), stage.width - 268);
  const top = y > stage.height - 170 ? y - 150 : y + 16;
  return (
    <div
      className="wh-office-card"
      style={{ transform: `translate(${left}px, ${top}px)` }}
      role="status"
    >
      <div className="wh-office-card-head">
        <span
          className="wh-swatch"
          style={{ background: identityColor(worker) }}
          aria-hidden="true"
        />
        <strong>{worker.label}</strong>
        <span>{worker.model}</span>
      </div>
      <p className={`wh-office-card-state is-${worker.state}`}>{stateLabel(worker, now)}</p>
      {worker.step ? <p className="wh-office-card-step">{worker.step}</p> : null}
      <dl>
        <div>
          <dt>Machine</dt>
          <dd>{MACHINE_LABEL[worker.machine]}</dd>
        </div>
        {worker.costUsd !== null ? (
          <div>
            <dt>Cost</dt>
            <dd>{formatCost(worker.costUsd)}</dd>
          </div>
        ) : null}
        {measured !== null ? (
          <div>
            <dt>Cache</dt>
            <dd className={`is-${verdict}`}>
              {formatPercent(measured)}
              {ceiling !== null ? <span> of {formatPercent(ceiling)} ceiling</span> : null}
            </dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}
