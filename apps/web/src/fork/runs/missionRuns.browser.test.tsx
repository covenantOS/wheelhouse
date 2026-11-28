import "@fontsource-variable/inter";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import "~/index.css";
import { demoFeed } from "../mission/feed/demoFeed";
import { MissionControl } from "../mission/MissionWindowRoot";
import { createRunActions } from "./client";

it.each([
  [1440, 900],
  [1280, 800],
] as const)("connects the Mission receipt controls at %ix%i", async (width, height) => {
  await page.viewport(width, height);
  const now = Date.parse("2026-11-17T15:00:00.000Z");
  const feed = demoFeed({ now, count: 14 });
  const receipt = feed.receipts[0]!;
  await using screen = await render(
    <MissionControl
      feed={feed}
      status="live"
      initialView="timeline"
      frozenNow={now}
      actions={createRunActions()}
    />,
    { router: false },
  );
  await act(() => document.querySelector<HTMLElement>(`[data-run-id="${receipt.runId}"]`)?.click());
  await expect.element(page.getByRole("button", { name: "Save as replay" })).toBeEnabled();
  await expect
    .element(page.getByRole("button", { name: "Undo", exact: true }).first())
    .toBeEnabled();
  await act(() => {
    const inspector = document.querySelector<HTMLElement>(".wh-inspector")!;
    inspector.scrollTop = inspector.scrollHeight;
  });
  await expect.element(page.getByRole("button", { name: "Save as replay" })).toBeVisible();
  await page.screenshot({
    path: `../../../../../.t3/screens/L10/mission-receipt-light-${width}x${height}.png`,
  });
  void screen;
});

it("enables the debugger for a live local run", async () => {
  await page.viewport(1440, 900);
  const now = Date.parse("2026-11-17T15:00:00.000Z");
  const feed = demoFeed({ now, count: 14 });
  const run = feed.runs.find((entry) => entry.state === "working" && entry.machine !== "cloud")!;
  await using screen = await render(
    <MissionControl
      feed={feed}
      status="live"
      initialView="timeline"
      frozenNow={now}
      actions={createRunActions()}
    />,
    { router: false },
  );
  await act(() => document.querySelector<HTMLElement>(`[data-run-id="${run.runId}"]`)?.click());
  await expect
    .element(page.getByRole("button", { name: "Pause before the next action" }))
    .toBeEnabled();
  await expect.element(page.getByRole("button", { name: "Run one action" })).toBeEnabled();
  await expect.element(page.getByRole("button", { name: "Skip the next action" })).toBeEnabled();
  await expect.element(page.getByRole("button", { name: "Resume" })).toBeEnabled();
  void screen;
});
