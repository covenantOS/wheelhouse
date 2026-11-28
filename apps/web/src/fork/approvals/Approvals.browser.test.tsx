/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in approvals.css. */
import "@fontsource-variable/inter";
import type { ApprovalRequest, ApprovalWindowKind } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "~/index.css";
import "../browser/shell/browserShell.css";
import "../design/skin.css";
import "../design/prototypes/guestPages.css";
import "../design/office/office.css";
import { BrowserShell } from "../browser/shell/BrowserShell";
import { createFakeSlpBrowserBridge } from "../browser/shell/fakeBridge";
import { designGuestRenderer } from "../design/prototypes/designGuestRenderer";
import { wheelhouseSnapshot } from "../design/prototypes/wheelhouseFixture";
import { ApprovalPreview, DEMO_APPROVAL_REQUESTS, ModeStrip, demoBatch } from "./index";
import type { ApprovalMode } from "./model";

const OUT = "../../../../../.t3/screens/L9";
const WIDE = [1440, 900] as const;
const LAPTOP = [1280, 800] as const;

const setTheme = (theme: "light" | "dark") => {
  document.documentElement.classList.toggle("dark", theme === "dark");
};

const guestShown = async () => {
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-fake-guest="tab-today-shell"].whg`)).not.toBeNull(),
  );
};

const finishAll = () => {
  for (const animation of document.getAnimations()) {
    const end = animation.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && Number.isFinite(end)) animation.finish();
    else {
      animation.pause();
      animation.currentTime = 600;
    }
  }
};

const seekAll = (time: number) => {
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = time;
  }
};

const pad = (value: number) => String(value).padStart(2, "0");

const scriptRequest = (offeredWindows: ReadonlyArray<ApprovalWindowKind>): ApprovalRequest => {
  const base = DEMO_APPROVAL_REQUESTS[0]!;
  return {
    ...base,
    id: "req-script" as ApprovalRequest["id"],
    offeredWindows,
    action: {
      ...base.action,
      toolName: "browser_script_write",
      operation: "evaluate",
      risk: "destructive",
      askEachTime: offeredWindows.length === 0,
      preview: {
        summary: "Write a page script on scripts.example.com",
        recipients: [],
        body: null,
        amount: null,
        target: null,
      },
    },
  };
};

function previewShell(
  mode: ApprovalMode,
  next: {
    readonly id: string | null;
    readonly torn: readonly string[];
    readonly requests: typeof DEMO_APPROVAL_REQUESTS | ReturnType<typeof demoBatch>;
    readonly step?: boolean;
  } = { id: null, torn: [], requests: DEMO_APPROVAL_REQUESTS },
) {
  const snapshot = wheelhouseSnapshot({});
  const fake = createFakeSlpBrowserBridge(snapshot);
  return (
    <div className="wh">
      <BrowserShell
        windowId={snapshot.windows[0]!.id}
        bridge={fake.bridge}
        guestRenderer={designGuestRenderer}
        slots={{ statusStrip: <ModeStrip mode={mode} /> }}
      />
      <div
        style={{
          position: "fixed",
          inset: "6px 7px 7px 240px",
          zIndex: 100,
          pointerEvents: "none",
        }}
      >
        <ApprovalPreview
          mode={mode}
          requests={next.requests}
          stamped={next.id}
          torn={next.torn}
          speed={next.step === true ? "step" : "normal"}
          ghost={
            next.step === true
              ? {
                  runKey: "demo-run",
                  target: { x: 35, y: 310, width: 180, height: 44, typedText: "masked" },
                  speed: "step",
                  debugger: true,
                }
              : null
          }
        />
      </div>
    </div>
  );
}

it.each([
  ["everything", "light", WIDE],
  ["everything", "light", LAPTOP],
  ["everything", "dark", WIDE],
  ["yolo", "light", WIDE],
] as const)("approval sheet %s %s %j", async (mode, theme, size) => {
  setTheme(theme);
  await page.viewport(size[0], size[1]);
  await using _screen = await render(previewShell(mode));
  await guestShown();
  await vi.waitFor(() => expect(document.querySelector(".whp-sheet")).not.toBeNull());
  finishAll();
  await expect.element(page.getByRole("list", { name: "Approval requests" }).first()).toBeVisible();
  await page.screenshot({ path: `${OUT}/approvals-${mode}-${theme}-${size[0]}x${size[1]}.png` });
  setTheme("light");
});

it("reviews forty replies in one sheet", async () => {
  await page.viewport(...WIDE);
  await using _screen = await render(
    previewShell("ask", { id: null, torn: [], requests: demoBatch(40) }),
  );
  await guestShown();
  await expect.element(page.getByText("Review 40 together")).toBeVisible();
  finishAll();
  await page.screenshot({ path: `${OUT}/approvals-batch-40-${WIDE[0]}x${WIDE[1]}.png` });
});

it("shows Step and its masked ghost", async () => {
  await page.viewport(...WIDE);
  await using _screen = await render(
    previewShell("ask", { id: null, torn: [], requests: DEMO_APPROVAL_REQUESTS, step: true }),
  );
  await guestShown();
  await expect.element(page.getByText("Waiting for Next")).toBeVisible();
  finishAll();
  await page.screenshot({ path: `${OUT}/approvals-step-ghost-${WIDE[0]}x${WIDE[1]}.png` });
});

it("offers only one approval for an ask-each-time page script", async () => {
  await using _screen = await render(<ApprovalPreview requests={[scriptRequest([])]} />);

  await expect
    .element(page.getByRole("button", { name: "Approve once", exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Runs a page script", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Write a page script on scripts.example.com", { exact: true }))
    .toBeVisible();
  expect(document.querySelector(".wha-window")).toBeNull();
  expect(page.getByRole("button", { name: "Allow once", exact: true }).elements()).toHaveLength(0);
  expect(page.getByText("Deletes", { exact: true }).elements()).toHaveLength(0);
});

it("lists only the time windows offered by the request", async () => {
  await using _screen = await render(
    <ApprovalPreview requests={[scriptRequest(["run", "always"])]} />,
  );

  const select = document.querySelector<HTMLSelectElement>(".wha-window");
  expect(select).not.toBeNull();
  expect([...select!.options].map((option) => [option.value, option.textContent])).toEqual([
    ["run", "This run"],
    ["always", "Always"],
  ]);
  await expect
    .element(page.getByRole("button", { name: "Allow this run", exact: true }))
    .toBeVisible();
  expect(select!.value).toBe("run");
});

it("captures the rubber stamp and tear-away motion", async () => {
  await page.viewport(...WIDE);
  const screen = await render(previewShell("everything"));
  await guestShown();
  finishAll();
  await screen.rerender(
    previewShell("everything", { id: "req-submit", torn: [], requests: DEMO_APPROVAL_REQUESTS }),
  );
  await expect.element(page.getByRole("img", { name: /^Approved/ })).toBeVisible();
  const stampTimes = Array.from({ length: 13 }, (_, index) => Math.round((index * 477) / 12));
  for (const [index, time] of stampTimes.entries()) {
    seekAll(time);
    await page.screenshot({ path: `${OUT}/motion-frames/stamp/${pad(index)}.png` });
  }
  finishAll();
  await page.screenshot({ path: `${OUT}/approval-stamped-${WIDE[0]}x${WIDE[1]}.png` });
  await screen.rerender(
    previewShell("everything", {
      id: "req-submit",
      torn: ["req-submit"],
      requests: DEMO_APPROVAL_REQUESTS,
    }),
  );
  await vi.waitFor(() => expect(document.querySelector(".whp-request.is-torn")).not.toBeNull());
  for (const [index, time] of Array.from({ length: 7 }, (_, index) =>
    Math.round((index * 220) / 6),
  ).entries()) {
    seekAll(time);
    await page.screenshot({ path: `${OUT}/motion-frames/tear/${pad(index)}.png` });
  }
  await screen[Symbol.asyncDispose]();
});
