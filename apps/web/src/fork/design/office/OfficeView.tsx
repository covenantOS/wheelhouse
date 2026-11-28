/* oxlint-disable shadcn/no-unknown-classes -- Office classes are defined in office.css. */
import { useEffect, useRef } from "react";

import { prefersReducedMotion } from "../motion";
import {
  OFFICE_SIZE,
  drawOffice,
  stateLabel,
  type OfficePalette,
  type OfficeWorker,
  type WorkerState,
} from "./officeScene";

const PALETTE_TOKENS: Record<keyof OfficePalette, string> = {
  floor: "--wh-sheet",
  room: "--wh-frame",
  wall: "--wh-rule-strong",
  desk: "--wh-sheet",
  ink: "--wh-ink",
  inkSoft: "--wh-ink-soft",
  inkFaint: "--wh-ink-faint",
  carbon: "--wh-carbon",
  canary: "--wh-canary",
  canaryInk: "--wh-canary-ink",
  red: "--wh-stamp-red",
  green: "--wh-stamp-green",
  graphite: "--wh-graphite",
  sheet: "--wh-sheet",
};

function readPalette(element: HTMLElement): OfficePalette {
  const probe = document.createElement("span");
  element.append(probe);
  const entries = Object.entries(PALETTE_TOKENS).map(([key, token]) => {
    probe.style.color = `var(${token})`;
    return [key, getComputedStyle(probe).color];
  });
  probe.remove();
  return Object.fromEntries(entries) as OfficePalette;
}

interface OfficeCanvasProps {
  readonly workers: readonly OfficeWorker[];
  readonly frozenAt?: number;
}

function OfficeCanvas({ workers, frozenAt }: OfficeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the canvas draw loop and its visibility observer while the office is mounted
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const palette = readPalette(canvas.parentElement ?? canvas);
    const fontFamily = getComputedStyle(canvas).fontFamily;
    const reducedMotion = prefersReducedMotion();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = OFFICE_SIZE.w * ratio;
    canvas.height = OFFICE_SIZE.h * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const paint = (t: number) => {
      drawOffice(context, workers, palette, t, { reducedMotion, fontFamily });
      canvas.dataset.paintedAt = t.toFixed(2);
    };
    if (frozenAt !== undefined || reducedMotion) {
      paint(frozenAt ?? 0);
      return;
    }
    let visible = true;
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
    });
    observer.observe(canvas);
    const start = performance.now();
    let last = 0;
    let frame = requestAnimationFrame(function tick(now) {
      frame = requestAnimationFrame(tick);
      if (!visible || document.visibilityState !== "visible") return;
      if (now - last < 1000 / 30 - 1) return;
      last = now;
      paint((now - start) / 1000);
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [workers, frozenAt]);

  return (
    <canvas
      ref={canvasRef}
      className="wh-office-canvas"
      style={{ aspectRatio: `${OFFICE_SIZE.w} / ${OFFICE_SIZE.h}` }}
      aria-hidden="true"
    />
  );
}

const STATE_ORDER: readonly WorkerState[] = [
  "waiting",
  "failed",
  "working",
  "rateLimited",
  "snoozed",
  "finished",
  "stopped",
];

export interface MissionControlProps {
  readonly workers: readonly OfficeWorker[];
  readonly frozenAt?: number;
}

export function MissionControl({ workers, frozenAt }: MissionControlProps) {
  const counts = new Map<WorkerState, number>();
  for (const worker of workers) counts.set(worker.state, (counts.get(worker.state) ?? 0) + 1);
  const sorted = [...workers].sort(
    (a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state),
  );
  return (
    <div className="wh-mission">
      <header className="wh-mission-head">
        <h1>Mission control</h1>
        <nav className="wh-mission-views" aria-label="Views">
          {["Office", "Grid", "Board", "Timeline", "Goals", "Cache and cost", "Bench"].map(
            (view) => (
              <button
                key={view}
                type="button"
                aria-current={view === "Office" ? "page" : undefined}
              >
                {view}
              </button>
            ),
          )}
        </nav>
        <div className="wh-mission-counts">
          <span className="is-waiting">{counts.get("waiting") ?? 0} waiting on you</span>
          <span>{counts.get("working") ?? 0} working</span>
          <span>{(counts.get("snoozed") ?? 0) + (counts.get("rateLimited") ?? 0)} paused</span>
          <span className="is-failed">{counts.get("failed") ?? 0} failed</span>
        </div>
      </header>
      <div className="wh-mission-body">
        <div className="wh-office-stage">
          <OfficeCanvas workers={workers} {...(frozenAt === undefined ? {} : { frozenAt })} />
        </div>
        <ol className="wh-mission-list" aria-label="Agents">
          {sorted.map((worker) => (
            <li key={worker.id}>
              <button type="button" className={`wh-mission-row is-${worker.state}`}>
                <span
                  className="wh-mission-swatch"
                  style={{ background: worker.color }}
                  aria-hidden="true"
                />
                <span className="wh-mission-row-text">
                  <strong>
                    {worker.name}
                    <span> {worker.model}</span>
                  </strong>
                  <span>{worker.task}</span>
                </span>
                <span className="wh-mission-state">{stateLabel(worker, frozenAt ?? 0)}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

export const DEMO_WORKERS: readonly OfficeWorker[] = [
  {
    id: "w1",
    name: "Claude Code",
    model: "Opus 5.5",
    room: "pc",
    seat: 0,
    state: "working",
    color: "#6f7ff0",
    screen: "#e0a400",
    task: "Harbor Line quote form",
  },
  {
    id: "w2",
    name: "Codex",
    model: "gpt-6.1",
    room: "pc",
    seat: 1,
    state: "waiting",
    color: "#3fb57a",
    screen: "#2d68b7",
    task: "Gulfside ad budget",
    walkStart: 0.4,
  },
  {
    id: "w3",
    name: "Kimi",
    model: "K3.1",
    room: "pc",
    seat: 2,
    state: "working",
    color: "#e09a3a",
    screen: "#7a4ad6",
    task: "GSP-0088 monthly report",
  },
  {
    id: "w4",
    name: "DeepSeek",
    model: "V4.1 Flash",
    room: "pc",
    seat: 3,
    state: "finished",
    color: "#5b93e0",
    screen: "#1f8a66",
    task: "Review replies, 12 drafted",
  },
  {
    id: "w5",
    name: "DeepSeek",
    model: "V4.1 Flash",
    room: "pc",
    seat: 4,
    state: "working",
    color: "#5b93e0",
    screen: "#d4483b",
    task: "Sub-agent: citations audit",
    parentId: "w4",
  },
  {
    id: "w6",
    name: "MiniMax",
    model: "M3.1 Flash",
    room: "pc",
    seat: 5,
    state: "failed",
    color: "#c46fd6",
    screen: "#6b7080",
    task: "Search export, sign-in expired",
  },
  {
    id: "w7",
    name: "Sonnet",
    model: "Sonnet 5.5",
    room: "mac",
    seat: 0,
    state: "snoozed",
    color: "#e07a9a",
    screen: "#d18a1c",
    task: "Sunday run sheet",
    wakeLabel: "2:30 PM",
  },
  {
    id: "w8",
    name: "Claude Code",
    model: "Sonnet 5.5",
    room: "lewis",
    seat: 0,
    state: "working",
    color: "#6f7ff0",
    screen: "#2f9a62",
    task: "Overnight digest",
  },
  {
    id: "w9",
    name: "Kimi",
    model: "K3.1",
    room: "lewis",
    seat: 1,
    state: "rateLimited",
    color: "#e09a3a",
    screen: "#3d78c9",
    task: "Site manual, Gulfside",
    backInSeconds: 42,
  },
  {
    id: "w10",
    name: "Codex",
    model: "gpt-6.1",
    room: "lewis",
    seat: 1,
    state: "stopped",
    color: "#3fb57a",
    screen: "#6b7080",
    task: "Stopped by you",
  },
  {
    id: "w11",
    name: "Devin",
    model: "SWE-2",
    room: "cloud",
    seat: 0,
    state: "working",
    color: "#45b3b0",
    screen: "#4152d6",
    task: "Flow bridge v2 branch",
  },
  {
    id: "w12",
    name: "Codex",
    model: "gpt-6.1 cloud",
    room: "cloud",
    seat: 1,
    state: "waiting",
    color: "#3fb57a",
    screen: "#e0a400",
    task: "Merge needs your OK",
  },
  {
    id: "w13",
    name: "Devin",
    model: "SWE-2",
    room: "cloud",
    seat: 2,
    state: "working",
    color: "#45b3b0",
    screen: "#c9a400",
    task: "Bench run 14 of 15",
  },
];
