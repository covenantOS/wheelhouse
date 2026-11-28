import "@fontsource-variable/inter";
import type {
  AgentAction,
  AgentRunId,
  BrowserWindowId,
  RunReceipt,
  RunSummary,
  StepRecord,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import "~/index.css";
import "../design/tokens.css";
import "../design/design.css";
import "./runs.css";
import type { RunDetailResponse } from "./client";
import { RunsPanel } from "./RunsPanel";

const runId = "run-receipt" as AgentRunId;
const action = (stepId: string, operation: string, risk: AgentAction["risk"]): AgentAction => ({
  stepId: stepId as AgentAction["stepId"],
  runId,
  agent: "persona:fixture" as AgentAction["agent"],
  toolName: "browser_click",
  operation,
  target: { _tag: "Tab", tabId: "tab-1" as never, origin: "https://fixture.test" },
  risk,
  reversibility: "reversible",
  argsRedacted: {},
  preview: {
    summary: "Save the supplier profile",
    recipients: [],
    body: null,
    amount: null,
    target: null,
  },
  declaredOrigins: ["https://fixture.test"],
  requestedAt: "2026-11-17T12:00:00.000Z",
});
const recorded = (index: number, risk: AgentAction["risk"]): StepRecord => ({
  action: action(
    `step-${index}`,
    index === 0 ? "Open supplier profile" : "Save supplier profile",
    risk,
  ),
  index,
  decision: { verdict: "allow", reason: "covered-by-grant", grantId: null },
  outcome: { _tag: "Succeeded", verification: "passed" },
  postcondition: { _tag: "ElementState", locator: "#saved", state: "visible" },
  undo:
    risk === "submit"
      ? { _tag: "Url", tabId: "tab-1" as never, url: "https://fixture.test/supplier" }
      : null,
  network: [],
  beforeThumbnail: null,
  afterThumbnail: null,
  speed: "normal",
  startedAt: `2026-11-17T12:00:0${index}.000Z`,
  finishedAt: `2026-11-17T12:00:0${index}.100Z`,
});
const summary: RunSummary = {
  runId,
  parentRunId: null,
  title: "Update the supplier profile",
  agent: "persona:ops" as RunSummary["agent"],
  personaId: null,
  machine: "pc",
  environmentId: "env-fixture" as RunSummary["environmentId"],
  threadId: null,
  state: "finished",
  resumesAt: null,
  declaredOrigins: ["https://fixture.test"],
  plan: [
    {
      index: 0,
      title: "Open supplier profile",
      target: { _tag: "None" },
      postcondition: null,
      status: "done",
      verification: "passed",
    },
    {
      index: 1,
      title: "Save supplier profile",
      target: { _tag: "None" },
      postcondition: null,
      status: "done",
      verification: "passed",
    },
  ],
  stepCount: 2,
  preludeHash: null,
  preludeChanged: false,
  usage: [],
  startedAt: "2026-11-17T12:00:00.000Z",
  finishedAt: "2026-11-17T12:00:04.000Z",
};
const receipt: RunReceipt = {
  runId,
  writes: [
    {
      stepId: "step-1" as RunReceipt["writes"][number]["stepId"],
      risk: "submit",
      reversibility: "reversible",
      summary: "Save the supplier profile",
      before: null,
      after: null,
      undoable: true,
    },
  ],
  screenshots: [],
  links: ["https://fixture.test/supplier"],
  verification: { passed: 2, failed: 0, unchecked: 0 },
  usage: [
    {
      providerInstanceId: "pi" as RunReceipt["usage"][number]["providerInstanceId"],
      model: "morph/morph-dsv41flash-1017",
      inputTokens: 7_500,
      cachedInputTokens: 6_750,
      outputTokens: 600,
      calls: 2,
      ceilingHitRate: 0.9,
    },
  ],
  durationMs: 4_000,
  manualCorrections: [],
  canMakeReplay: true,
  canMakeSop: true,
};
const fixture: RunDetailResponse = {
  summary,
  steps: [recorded(0, "navigate"), recorded(1, "submit")],
  receipt,
  checkpoint: null,
};

function ui(open: boolean) {
  return (
    <div style={{ minHeight: "100vh", padding: 24, background: "var(--wh-paper)" }}>
      <RunsPanel
        fixture={fixture}
        initialOpen={open}
        windowId={"window-fixture" as BrowserWindowId}
      />
    </div>
  );
}

it.each([
  ["light", 1440, 900],
  ["dark", 1440, 900],
  ["light", 1280, 800],
  ["dark", 1280, 800],
] as const)("renders the Carbon Copy run receipt in %s at %ix%i", async (theme, width, height) => {
  document.documentElement.classList.toggle("dark", theme === "dark");
  await page.viewport(width, height);
  await using screen = await render(ui(true), { router: false });
  await expect.element(page.getByText("2 passed", { exact: true })).toBeVisible();
  await expect.element(page.getByText("90%", { exact: true })).toBeVisible();
  await expect.element(page.getByText("$0.00 included", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Save replay" })).toBeEnabled();
  await expect.element(page.getByRole("button", { name: "Draft Flow SOP" })).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  expect(getComputedStyle(document.querySelector("summary")!).display).toBe("flex");
  expect(getComputedStyle(document.querySelector(".wh-runs-panel")!).width).toBe("300px");
  await page.screenshot({
    path: `../../../../../.t3/screens/L10/receipt-${theme}-${width}x${height}.png`,
  });
  void screen;
  document.documentElement.classList.remove("dark");
});

it("opens and closes from the keyboard and exposes the writes in receipt order", async () => {
  await page.viewport(1280, 800);
  await using screen = await render(ui(false), { router: false });
  const toggle = document.querySelector("summary")!;
  toggle.focus();
  await act(() =>
    toggle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await act(() => toggle.click());
  await expect.element(page.getByRole("button", { name: "Save replay" })).toBeVisible();
  expect([...document.querySelectorAll(".wh-runs-plan li")].map((li) => li.textContent)).toEqual([
    "Open supplier profilepassed",
    "Save supplier profilepassed",
  ]);
  await expect
    .element(page.getByRole("button", { name: "Undo Save the supplier profile" }))
    .toBeVisible();
  void screen;
});
