import type { BrowserWindowId, SlpBrowserBridge } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "~/index.css";
import { BrowserShell } from "../browser/shell/BrowserShell";
import { createFakeBrowserSnapshot, createFakeSlpBrowserBridge } from "../browser/shell/fakeBridge";
import { visualGuestRenderer } from "../browser/shell/fakeGuestRenderer";
import "../browser/shell/browserShell.css";
import { BoostsPanel } from "../boosts/BoostsPanel";
import { TidySheet } from "../tidy/TidySheet";
import { installAreaClient } from "./areaClient";
import { historyCommandProvider } from "./commandProvider";

const HISTORY_MATCHES = [
  {
    url: "https://docs.stripe.com/invoicing/reconcile",
    title: "Reconcile invoices at the end of a quarter",
    visitedAt: "2026-11-16T09:12:00.000Z",
    score: 0.81,
    via: "both",
  },
  {
    url: "https://www.notion.so/tampa/quarterly-close",
    title: "Quarterly close checklist",
    visitedAt: "2026-11-14T16:40:00.000Z",
    score: 0.74,
    via: "vector",
  },
  {
    url: "https://quickbooks.intuit.com/app/invoices",
    title: "Invoices",
    visitedAt: "2026-11-10T11:05:00.000Z",
    score: 0.69,
    via: "text",
  },
];

const BOOSTS = [
  {
    id: "boost-1",
    origin: "https://github.com",
    name: "Hide the Copilot button",
    css: "[data-copilot] { display: none; }",
    js: null,
    enabled: true,
    author: "agent",
    updatedAt: "2026-11-16T12:00:00.000Z",
  },
  {
    id: "boost-2",
    origin: "https://github.com",
    name: "Wider file list",
    css: ".react-directory-filename-column { width: 96%; }",
    js: null,
    enabled: false,
    author: "will",
    updatedAt: "2026-11-15T12:00:00.000Z",
  },
];

const TIDY = {
  changes: [
    {
      _tag: "Group",
      folderTitle: "Stripe docs",
      itemIds: ["today-shell", "today-electron"],
    },
    { _tag: "Rename", itemId: "today-shell", title: "Stripe invoicing" },
    { _tag: "Archive", itemIds: ["today-electron"] },
  ],
  proposedAt: "2026-11-17T04:00:00.000Z",
};

/** The area bridge the desktop preload exposes, answered from canned data. */
const installFakeAreas = () => {
  installAreaClient({
    available: true,
    invoke: async <A,>(area: string, method: string): Promise<A | null> => {
      if (area === "history" && method === "search") return HISTORY_MATCHES as A;
      if (area === "boosts" && method === "list") return BOOSTS as A;
      if (area === "tidy" && method === "propose") return TIDY as A;
      return null;
    },
    on: () => () => undefined,
  });
};

const openShell = async (
  slotsFor: (context: {
    readonly windowId: BrowserWindowId;
    readonly bridge: SlpBrowserBridge;
  }) => Parameters<typeof BrowserShell>[0]["slots"],
) => {
  installFakeAreas();
  const snapshot = createFakeBrowserSnapshot();
  const windowId = snapshot.windows[0]?.id;
  if (!windowId) throw new Error("Fake browser window missing");
  const fake = createFakeSlpBrowserBridge(snapshot);
  const screen = await render(
    <BrowserShell
      windowId={windowId}
      bridge={fake.bridge}
      guestRenderer={visualGuestRenderer}
      slots={slotsFor({ windowId, bridge: fake.bridge }) ?? {}}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "Browser shell" })).toBeVisible();
  return { screen, fake, windowId };
};

it("captures the tidy review sheet at 1440x900 and 1280x800", async () => {
  await page.viewport(1440, 900);
  const { screen } = await openShell(({ windowId, bridge }) => ({
    rightDock: <TidySheet windowId={windowId} bridge={bridge} />,
  }));
  await expect.element(screen.getByRole("heading", { name: "Tidy up" })).toBeVisible();
  await vi.waitFor(() =>
    expect(document.querySelectorAll(".wh-tidy-row").length).toBeGreaterThan(0),
  );
  await page.screenshot({ path: "../../../../../.t3/screens/L21/tidy-1440x900.png" });
  await page.viewport(1280, 800);
  await vi.waitFor(() => expect(window.innerWidth).toBe(1280));
  await page.screenshot({ path: "../../../../../.t3/screens/L21/tidy-1280x800.png" });
});

it("captures semantic history in the command bar at 1440x900", async () => {
  await page.viewport(1440, 900);
  const { screen } = await openShell(() => ({ commandProviders: [historyCommandProvider] }));
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect.element(screen.getByRole("dialog", { name: "Commands" })).toBeVisible();
  await userEvent.type(
    screen.getByRole("textbox", { name: "Type a command" }),
    "square up the bills for the quarter",
  );
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Reconcile invoices at the end of a quarter"),
  );
  await page.screenshot({ path: "../../../../../.t3/screens/L21/history-1440x900.png" });
});

it("captures the boosts panel at 1280x800", async () => {
  await page.viewport(1280, 800);
  await openShell(({ windowId, bridge }) => ({
    rightDock: <BoostsPanel windowId={windowId} bridge={bridge} />,
  }));
  await vi.waitFor(() =>
    expect(document.querySelectorAll(".wh-boosts-row").length).toBeGreaterThan(0),
  );
  await page.screenshot({ path: "../../../../../.t3/screens/L21/boosts-1280x800.png" });
});
