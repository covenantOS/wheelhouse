/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in the design stylesheets imported below. */
import "@fontsource-variable/inter";
import type { BrowserItemId } from "@t3tools/contracts";
import type { CSSProperties } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../../test/render";
import "~/index.css";
import "../../browser/shell/browserShell.css";
import "../tokens.css";
import "../design.css";
import "../skin.css";
import "./guestPages.css";
import "./prototypes.css";
import "../office/office.css";
import { BrowserShell } from "../../browser/shell/BrowserShell";
import { createFakeSlpBrowserBridge } from "../../browser/shell/fakeBridge";
import { DEMO_WORKERS, MissionControl } from "../office/OfficeView";
import { ApprovalsSheet, ModeStrip, type ApprovalMode } from "./ApprovalsSheet";
import { designGuestRenderer } from "./designGuestRenderer";
import { wheelhouseSnapshot } from "./wheelhouseFixture";

type Theme = "light" | "dark";
type Size = readonly [number, number];

const OUT = "../../../../../../.t3/screens/design";
const FRAMES = "__screenshots__/motion-frames";
const WIDE: Size = [1440, 900];
const LAPTOP: Size = [1280, 800];
const pad = (value: number) => String(value).padStart(2, "0");
const label = (size: Size) => `${size[0]}x${size[1]}`;

function setTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

async function guestShown(itemId = "today-shell") {
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-fake-guest="tab-${itemId}"].whg`)).not.toBeNull(),
  );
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

function seekAll(time: number) {
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = time;
  }
}

async function scrub(name: string, times: readonly number[]) {
  for (const [index, time] of times.entries()) {
    seekAll(time);
    await page.screenshot({ path: `${FRAMES}/${name}/${pad(index)}.png` });
  }
}

function ramp(totalMs: number, steps: number) {
  return Array.from({ length: steps + 1 }, (_, index) => Math.round((totalMs * index) / steps));
}

function approvalsShell(mode: ApprovalMode, stamped: string | null, torn: readonly string[]) {
  const snapshot = wheelhouseSnapshot({});
  const fake = createFakeSlpBrowserBridge(snapshot);
  const windowId = snapshot.windows[0]!.id;
  return (
    next: { readonly stamped: string | null; readonly torn: readonly string[] } = { stamped, torn },
  ) => (
    <div className="wh">
      <BrowserShell
        windowId={windowId}
        bridge={fake.bridge}
        guestRenderer={designGuestRenderer}
        slots={{
          statusStrip: <ModeStrip mode={mode} />,
          pageOverlay: (itemId: BrowserItemId) =>
            itemId === ("today-shell" as BrowserItemId) ? (
              <div className="whp-sheet-layer">
                <ApprovalsSheet mode={mode} stamped={next.stamped} torn={next.torn} />
              </div>
            ) : null,
        }}
      />
    </div>
  );
}

it.each([
  ["everything", "light", WIDE, true],
  ["everything", "light", LAPTOP, false],
  ["yolo", "light", WIDE, false],
  ["everything", "dark", WIDE, false],
] as const)("approvals %s %s %j", async (mode, theme, size, withFrames) => {
  setTheme(theme);
  const shell = approvalsShell(mode, null, []);
  await page.viewport(size[0], size[1]);
  const screen = await render(shell());
  await guestShown();
  await vi.waitFor(() => expect(document.querySelector(".whp-sheet")).not.toBeNull());
  finishAll();
  await page.screenshot({ path: `${OUT}/approvals-${mode}-${theme}-${label(size)}.png` });
  if (withFrames) {
    await screen.rerender(shell({ stamped: "req-submit", torn: [] }));
    await vi.waitFor(() => expect(document.querySelector(".wh-stamp")).not.toBeNull());
    await scrub("approval-stamp", [0, 30, 60, 90, 120, 160, 210, 270, 340, 420, 477]);
    finishAll();
    await page.screenshot({ path: `${OUT}/approval-stamped-${label(size)}.png` });
    await screen.rerender(shell({ stamped: "req-submit", torn: ["req-submit"] }));
    await vi.waitFor(() => expect(document.querySelector(".whp-request.is-torn")).not.toBeNull());
    await scrub("approval-tear", ramp(220, 6));
  }
  await screen[Symbol.asyncDispose]();
  setTheme("light");
});

function Office({ time }: { readonly time: number }) {
  return (
    <div className="wh" data-wh-space style={{ "--slp-space-color": "#4152d6" } as CSSProperties}>
      <MissionControl workers={DEMO_WORKERS} frozenAt={time} />
    </div>
  );
}

async function officePainted(time: number) {
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLCanvasElement>(".wh-office-canvas")?.dataset.paintedAt).toBe(
      time.toFixed(2),
    ),
  );
}

it.each([
  ["light", WIDE],
  ["light", LAPTOP],
  ["dark", WIDE],
] as const)("office view %s %j", async (theme, size) => {
  setTheme(theme);
  await page.viewport(size[0], size[1]);
  await using _screen = await render(<Office time={1.2} />);
  await officePainted(1.2);
  await page.screenshot({ path: `${OUT}/office-${theme}-${label(size)}.png` });
  setTheme("light");
});

it.each([
  [0, 15],
  [15, 30],
] as const)("office view motion frames %i to %i", async (first, last) => {
  await page.viewport(WIDE[0], WIDE[1]);
  await using screen = await render(<Office time={first / 10} />);
  for (let frame = first; frame < last; frame += 1) {
    const time = frame / 10;
    await screen.rerender(<Office time={time} />);
    await officePainted(time);
    await page.screenshot({ path: `${FRAMES}/office/${pad(frame)}.png` });
  }
});
