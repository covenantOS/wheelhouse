/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in human.css. */
import "@fontsource-variable/inter";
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
import { DEMO_ASKS, HumanPreview } from "./index";
import type { HumanPendingAsk } from "./model";

const OUT = "../../../../../.t3/screens/L15";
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

function previewSheet() {
  const snapshot = wheelhouseSnapshot({});
  const fake = createFakeSlpBrowserBridge(snapshot);
  return (
    <div className="wh">
      <BrowserShell
        windowId={snapshot.windows[0]!.id}
        bridge={fake.bridge}
        guestRenderer={designGuestRenderer}
      />
      <div
        style={{
          position: "fixed",
          inset: "6px 7px 7px 240px",
          zIndex: 100,
          pointerEvents: "none",
        }}
      >
        <HumanPreview />
      </div>
    </div>
  );
}

it("renders every ask kind in one inbox", async () => {
  await page.viewport(...WIDE);
  await using _screen = await render(previewSheet());
  await guestShown();
  await expect.element(page.getByRole("region", { name: "Ask Will" })).toBeVisible();
  const kinds = Array.from(document.querySelectorAll(".whh-card")).map((card) =>
    card.getAttribute("data-kind"),
  );
  expect(kinds).toEqual([
    "Confirm",
    "Choice",
    "Text",
    "Number",
    "PickTab",
    "PickElement",
    "PickFile",
    "Form",
    "Review",
    "ApproveBatch",
  ]);
  finishAll();
  await page.screenshot({ path: `${OUT}/human-inbox-1440x900.png` });
});

it("reviews forty rows in one batch", async () => {
  await page.viewport(...WIDE);
  await using _screen = await render(previewSheet());
  await guestShown();
  const rows = document.querySelectorAll(".whh-batch-row");
  expect(rows).toHaveLength(40);
  await expect.element(page.getByText("40 rows")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Send 40 of 40" })).toBeVisible();
  const batch = document.querySelector(".whh-batch");
  batch?.scrollIntoView({ block: "center" });
  finishAll();
  await page.screenshot({ path: `${OUT}/human-batch-1440x900.png` });
});

it("keeps the inbox on a laptop screen", async () => {
  await page.viewport(...LAPTOP);
  await using _screen = await render(previewSheet());
  await guestShown();
  await expect.element(page.getByRole("region", { name: "Ask Will" })).toBeVisible();
  finishAll();
  await page.screenshot({ path: `${OUT}/human-inbox-1280x800.png` });
});

it("shows the sheet in the dark sheet", async () => {
  setTheme("dark");
  await page.viewport(...WIDE);
  await using _screen = await render(previewSheet());
  await guestShown();
  await expect.element(page.getByRole("region", { name: "Ask Will" })).toBeVisible();
  finishAll();
  await page.screenshot({ path: `${OUT}/human-inbox-dark-1440x900.png` });
  setTheme("light");
});

it("answers a confirm and stamps the card", async () => {
  await page.viewport(...WIDE);
  const answered: Array<{ readonly id: string; readonly value: unknown }> = [];
  const snapshot = wheelhouseSnapshot({});
  const fake = createFakeSlpBrowserBridge(snapshot);
  await using _screen = await render(
    <div className="wh">
      <BrowserShell
        windowId={snapshot.windows[0]!.id}
        bridge={fake.bridge}
        guestRenderer={designGuestRenderer}
      />
      <div
        style={{
          position: "fixed",
          inset: "6px 7px 7px 240px",
          zIndex: 100,
          pointerEvents: "none",
        }}
      >
        <HumanPreview
          asks={DEMO_ASKS.slice(0, 1)}
          onAnswer={(card, value) => answered.push({ id: card.id, value })}
        />
      </div>
    </div>,
  );
  await guestShown();
  await page.getByRole("button", { name: "Yes" }).click();
  await vi.waitFor(() => expect(answered).toHaveLength(1));
  expect(answered[0]?.value).toBe(true);
});

it("opens all forty rows on one screen at both laptop sizes", async () => {
  for (const [size, name] of [
    [WIDE, "1440x900"],
    [LAPTOP, "1280x800"],
  ] as const) {
    await page.viewport(size[0], size[1]);
    await using _screen = await render(previewSheet());
    await guestShown();
    await page.getByRole("button", { name: "Review all" }).click();
    const rows = Array.from(document.querySelectorAll(".whh-desk-row"));
    expect(rows).toHaveLength(40);
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(size[1]);
      expect(box.height).toBeGreaterThanOrEqual(24);
    }
    await page
      .getByRole("region", { name: "Batch review" })
      .getByRole("button", { name: "Skip Reply to client 3" })
      .click();
    await expect.element(page.getByRole("button", { name: "Send 39 of 40" }).first()).toBeVisible();
    finishAll();
    await page.screenshot({ path: `${OUT}/human-batch-desk-${name}.png` });
  }
});

it("answers a batch with a verdict for every row", async () => {
  await page.viewport(...WIDE);
  const sent: Array<{
    readonly value: unknown;
    readonly batch: ReadonlyArray<{ readonly rowId: string; readonly verdict: string }> | undefined;
  }> = [];
  const batchAsk = DEMO_ASKS.filter((pending) => pending.ask.kind._tag === "ApproveBatch");
  await using _screen = await render(
    <div className="wh" style={{ position: "relative", height: 900 }}>
      <HumanPreview
        asks={batchAsk}
        onAnswer={(_card, value, _remember, batch) => sent.push({ value, batch })}
      />
    </div>,
  );
  await page.getByRole("button", { name: "Skip Reply to client 2" }).click();
  await page.getByRole("button", { name: /Send 39 of 40/ }).click();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.batch).toHaveLength(40);
  expect(
    sent[0]?.batch?.filter((entry) => entry.verdict === "skip").map((entry) => entry.rowId),
  ).toEqual(["row-2"]);
});

it("answers a review, a multiple choice, a code and a form", async () => {
  await page.viewport(...WIDE);
  const sent: Array<{ readonly id: string; readonly value: unknown }> = [];
  const only = (tag: string) => DEMO_ASKS.filter((pending) => pending.ask.kind._tag === tag);
  const multiple: HumanPendingAsk = {
    ...only("Choice")[0]!,
    ask: {
      ...only("Choice")[0]!.ask,
      id: "ask-multi" as never,
      kind: {
        _tag: "Choice",
        options: [
          { id: "a", label: "Residential" },
          { id: "b", label: "Commercial" },
        ],
        multiple: true,
      },
    },
  };
  await using _screen = await render(
    <div className="wh" style={{ position: "relative", height: 1800 }}>
      <HumanPreview
        asks={[...only("Review"), multiple, ...only("Number"), ...only("Form")]}
        onAnswer={(card, value) => sent.push({ id: card.id, value })}
      />
    </div>,
  );
  await page.getByRole("button", { name: "Looks right" }).click();
  await page.getByRole("checkbox", { name: "Residential" }).click();
  await page.getByRole("checkbox", { name: "Commercial" }).click();
  await page.getByRole("button", { name: "Answer" }).first().click();
  await page.getByRole("textbox", { name: "Your answer" }).fill("012345");
  await page.getByRole("button", { name: "Answer" }).nth(1).click();
  await vi.waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[0]).toEqual({ id: "ask-review", value: "approved" });
  expect(sent[1]).toEqual({ id: "ask-multi", value: ["a", "b"] });
  expect(sent[2]).toEqual({ id: "ask-number", value: "012345" });
  expect(
    (await page.getByRole("button", { name: "Answer" }).nth(2).element()).hasAttribute("disabled"),
  ).toBe(true);
});

it("fits a phone: the ask sheet fills a 390 wide screen", async () => {
  await page.viewport(390, 844);
  await using _screen = await render(
    <div className="wh" style={{ position: "relative", width: 390, height: 844 }}>
      <HumanPreview
        asks={DEMO_ASKS.slice(0, 4)}
        presence={[{ device: "phone", lastInputAt: 1_800_000_000_000 }]}
      />
    </div>,
  );
  await expect.element(page.getByRole("region", { name: "Ask Will" })).toBeVisible();
  const sheet = document.querySelector(".whh-sheet")!.getBoundingClientRect();
  expect(sheet.width).toBeLessThanOrEqual(390);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  finishAll();
  await page.screenshot({ path: `${OUT}/human-phone-web-390x844.png` });
});
