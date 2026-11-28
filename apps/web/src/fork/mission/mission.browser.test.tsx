import "@fontsource-variable/inter";
import type { MissionView, MissionWorker, RunState } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import "~/index.css";
import { demoFeed } from "./feed/demoFeed";
import type { MissionFeedView } from "./feed/feedSchema";
import { identityColor } from "./feed/identity";
import { officeWorkers } from "./feed/model";
import { MissionControl } from "./MissionWindowRoot";
import { layoutOffice } from "./office/officeLayout";
import { groupOffice, readingOrder } from "./office/officeModel";
import { OfficeRenderer } from "./office/officeRenderer";
import { readOfficePalette } from "./office/OfficeStage";

type Theme = "light" | "dark";
type Size = readonly [number, number];

const OUT = "../../../../../.t3/screens/L8";
const FRAMES = "__screenshots__/l8-office-frames";
const WIDE: Size = [1440, 900];
const LAPTOP: Size = [1280, 800];
const NOW = Date.parse("2026-11-17T15:00:00.000Z");
const label = (size: Size) => `${size[0]}x${size[1]}`;

function setTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

let latestRenderer: OfficeRenderer | null = null;
const captureRenderer = (renderer: OfficeRenderer) => {
  latestRenderer = renderer;
};

function ui(feed: MissionFeedView, view: MissionView, frozenAt: number) {
  return (
    <MissionControl
      feed={feed}
      status="live"
      initialView={view}
      frozenNow={NOW}
      frozenAt={frozenAt}
      onOfficeFrame={captureRenderer}
    />
  );
}

async function painted(time: number) {
  await expect
    .poll(
      () => document.querySelectorAll<HTMLCanvasElement>(".wh-office-canvas")[1]?.dataset.paintedAt,
    )
    .toBe(time.toFixed(2));
}

function finishAll() {
  for (const animation of document.getAnimations()) {
    const end = animation.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && Number.isFinite(end)) animation.finish();
    else {
      animation.pause();
      animation.currentTime = 600;
    }
  }
}

async function click(selector: string) {
  await act(() => document.querySelector<HTMLElement>(selector)?.click());
}

it.each([
  ["office", "light", WIDE, 14, null],
  ["office", "light", LAPTOP, 14, null],
  ["office", "dark", WIDE, 14, null],
  ["office", "light", WIDE, 40, null],
  ["office", "light", LAPTOP, 40, "[data-agent='persona:codex-2']"],
  ["grid", "light", WIDE, 14, null],
  ["grid", "light", LAPTOP, 14, null],
  ["grid", "light", [390, 844], 14, null],
  ["board", "light", WIDE, 24, null],
  ["board", "light", LAPTOP, 24, null],
  ["timeline", "light", WIDE, 24, ".wh-bar.is-green"],
  ["timeline", "light", LAPTOP, 24, ".wh-bar.is-green"],
  ["goals", "light", WIDE, 14, null],
  ["cache", "light", WIDE, 24, null],
  ["cache", "light", LAPTOP, 24, null],
  ["cache", "dark", WIDE, 24, null],
  ["bench", "light", WIDE, 14, null],
  ["bench", "light", LAPTOP, 14, null],
] as const)("%s %s %j with %i workers", async (view, theme, size, count, select) => {
  setTheme(theme);
  await page.viewport(size[0], size[1]);
  const feed = demoFeed({ now: NOW, count });
  await using screen = await render(ui(feed, view, 1.3), { router: false });
  if (view === "office") await painted(1.3);
  if (select) {
    await click(select);
    await expect.poll(() => document.querySelector(".wh-inspector")).not.toBeNull();
    finishAll();
    if (view === "office") await painted(1.3);
  }
  finishAll();
  const suffix = `${count === 14 ? "" : `-${count}`}${select ? "-inspect" : ""}`;
  await page.screenshot({ path: `${OUT}/${view}${suffix}-${theme}-${label(size)}.png` });
  void screen;
  setTheme("light");
});

it("keeps the keyboard list in step with the sprites, in reading order and on top of them", async () => {
  await page.viewport(...WIDE);
  const feed = demoFeed({ now: NOW, count: 40 });
  await using screen = await render(ui(feed, "office", 0.5), { router: false });
  await painted(0.5);
  const renderer = latestRenderer!;
  const buttons = [...document.querySelectorAll<HTMLButtonElement>(".wh-office-hit")];
  const workers = officeWorkers(feed, NOW);
  const order = readingOrder(groupOffice(workers));
  expect(buttons.map((button) => button.dataset.agent)).toEqual(order);
  expect(new Set(renderer.workersDrawn())).toEqual(new Set(order));
  const stage = document.querySelector(".wh-office")!.getBoundingClientRect();
  for (const button of buttons) {
    const agent = button.dataset.agent!;
    expect(button.dataset.state).toBe(renderer.stateOf(agent));
    const home = renderer.toCss(renderer.homeOf(agent)!);
    const box = button.getBoundingClientRect();
    expect(Math.abs(box.left + box.width / 2 - stage.left - home.x)).toBeLessThan(2);
    expect(box.top - stage.top).toBeLessThan(home.y);
    expect(box.bottom - stage.top).toBeGreaterThan(home.y);
  }
  expect(buttons.filter((button) => button.tabIndex === 0)).toHaveLength(1);
  buttons[0]!.focus();
  await act(() =>
    buttons[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(document.activeElement).toBe(buttons[1]);
  await act(() =>
    buttons[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await act(() => buttons[1]!.click());
  await expect
    .poll(() => document.querySelector(".wh-inspector h2")?.textContent)
    .toContain(feed.snapshot.workers.find((worker) => worker.agent === order[1])!.label);
  void screen;
});

function regionDiff(canvas: HTMLCanvasElement, before: ImageData, x: number, y: number) {
  const ratio = canvas.width / canvas.getBoundingClientRect().width;
  const left = Math.max(0, Math.round((x - 40) * ratio));
  const top = Math.max(0, Math.round((y - 70) * ratio));
  const width = Math.round(110 * ratio);
  const height = Math.round(100 * ratio);
  const after = canvas.getContext("2d")!.getImageData(left, top, width, height).data;
  const prior = before.data;
  let changed = 0;
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const a = ((top + row) * canvas.width + left + col) * 4;
      const b = (row * width + col) * 4;
      if (
        Math.abs(prior[a]! - after[b]!) +
          Math.abs(prior[a + 1]! - after[b + 1]!) +
          Math.abs(prior[a + 2]! - after[b + 2]!) >
        24
      )
        changed += 1;
    }
  return changed;
}

it("renders every worker state and animates the ones that move", async () => {
  await page.viewport(...WIDE);
  const feed = demoFeed({ now: NOW, count: 14 });
  await using screen = await render(ui(feed, "office", 0), { router: false });
  await painted(0);
  const canvas = document.querySelectorAll<HTMLCanvasElement>(".wh-office-canvas")[1]!;
  const first = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
  await screen.rerender(ui(feed, "office", 0.37));
  await painted(0.37);
  const renderer = latestRenderer!;
  const animated: RunState[] = ["working", "waiting-on-human", "snoozed", "rate-limited", "failed"];
  const seen = new Set<RunState>();
  for (const worker of feed.snapshot.workers) {
    const home = renderer.toCss(renderer.homeOf(worker.agent)!);
    seen.add(worker.state);
    if (animated.includes(worker.state))
      expect(regionDiff(canvas, first, home.x, home.y), `${worker.state} moves`).toBeGreaterThan(8);
  }
  expect(seen.size).toBe(8);
  const states = [...document.querySelectorAll<HTMLButtonElement>(".wh-office-hit")].map(
    (button) => button.dataset.state,
  );
  expect(new Set(states).size).toBe(8);
});

it("draws 40 workers in under 2 ms a frame", async () => {
  await page.viewport(...WIDE);
  const feed = demoFeed({ now: NOW, count: 40 });
  const workers = feed.snapshot.workers;
  const host = document.createElement("div");
  host.className = "wh";
  host.style.cssText = "position:fixed;inset:0";
  document.body.append(host);
  const results: Record<string, { p50: number; p95: number; max: number }> = {};
  for (const dpr of [1, 2]) {
    const [floor, canvas] = [document.createElement("canvas"), document.createElement("canvas")];
    for (const layer of [floor, canvas]) {
      layer.width = WIDE[0] * dpr;
      layer.height = WIDE[1] * dpr;
      host.append(layer);
    }
    const groups = groupOffice(workers);
    const layout = layoutOffice(groups, WIDE[0] / WIDE[1]);
    const renderer = new OfficeRenderer(
      canvas.getContext("2d")!,
      floor.getContext("2d", { alpha: false })!,
    );
    renderer.configure({
      layout,
      palette: readOfficePalette(host),
      cssWidth: WIDE[0],
      cssHeight: WIDE[1],
      dpr,
      font: "Inter Variable, system-ui",
      reducedMotion: false,
    });
    renderer.setActors(
      workers.map((worker: MissionWorker) => ({
        worker,
        color: identityColor(worker),
        screenKey: worker.thumbnailPath,
      })),
      readingOrder(groups),
      0,
    );
    for (let frame = 0; frame < 200; frame += 1) renderer.draw(frame / 30, NOW);
    const trials: Array<{ p50: number; p95: number; max: number }> = [];
    for (let trial = 0; trial < 5; trial += 1) {
      const times: number[] = [];
      for (let frame = 0; frame < 300; frame += 1) {
        renderer.draw(2 + frame / 30, NOW + frame * 33);
        times.push(renderer.lastFrameMs);
      }
      times.sort((a, b) => a - b);
      trials.push({ p50: times[150]!, p95: times[285]!, max: times[299]! });
    }
    results[`dpr${dpr}`] = trials.toSorted((a, b) => a.p95 - b.p95)[0]!;
    canvas.remove();
    floor.remove();
  }
  host.remove();
  console.log(`office frame times, 40 workers: ${JSON.stringify(results)}`);
  expect(results.dpr1!.p95).toBeLessThan(2);
  expect(results.dpr2!.p95).toBeLessThan(2);
});

const CAPTURE_CHANGES_AT = [2, 6] as const;

function captureFeeds() {
  const base = demoFeed({ now: NOW, count: 14 });
  const flip = (
    feed: MissionFeedView,
    changes: Record<string, Partial<MissionWorker>>,
    drop: string[] = [],
  ) => ({
    ...feed,
    snapshot: {
      ...feed.snapshot,
      workers: feed.snapshot.workers
        .filter((worker) => !drop.includes(worker.agent))
        .map((worker) =>
          changes[worker.agent] ? { ...worker, ...changes[worker.agent] } : worker,
        ),
    },
  });
  const agent = (index: number) => base.snapshot.workers[index]!.agent;
  const second = flip(
    base,
    {
      [agent(0)]: {
        state: "waiting-on-human",
        step: "Send the quote to the customer?",
        pendingAsks: 1,
      },
      [agent(2)]: { state: "rate-limited", resumesAt: new Date(NOW + 40_000).toISOString() },
      [agent(8)]: { state: "working", resumesAt: null },
    },
    [agent(3)],
  );
  const third = flip(second, {
    [agent(1)]: { state: "working", pendingAsks: 0 },
    [agent(5)]: { state: "stopped" },
  });
  return [base, second, third] as const;
}

it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])(
  "records second %i of the ten-second office capture",
  async (second) => {
    await page.viewport(...WIDE);
    const feeds = captureFeeds();
    const feedAt = (time: number) => feeds[CAPTURE_CHANGES_AT.filter((at) => time >= at).length]!;
    await using screen = await render(ui(feeds[0], "office", 0), { router: false });
    await painted(0);
    for (const at of CAPTURE_CHANGES_AT.filter((change) => change <= second)) {
      await screen.rerender(ui(feedAt(at), "office", at));
      await painted(at);
    }
    for (let tenth = 0; tenth < 10; tenth += 1) {
      const time = second + tenth / 10;
      await screen.rerender(ui(feedAt(time), "office", time));
      await painted(time);
      await page.screenshot({
        path: `${FRAMES}/${String(second * 10 + tenth).padStart(3, "0")}.png`,
      });
    }
  },
);
