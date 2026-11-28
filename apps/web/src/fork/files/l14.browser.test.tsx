import { expect, it, onTestFinished } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { DownloadPlacement, OtpSiteSettings } from "@t3tools/contracts";

import { render } from "../../../test/render";
import "~/index.css";
import "../browser/shell/browserShell.css";
import { BrowserShell } from "../browser/shell/BrowserShell";
import { createFakeBrowserSnapshot, createFakeSlpBrowserBridge } from "../browser/shell/fakeBridge";
import { visualGuestRenderer } from "../browser/shell/fakeGuestRenderer";
import { installAreaClient } from "../history/areaClient";
import { TwoFactorSettings } from "../secrets/TwoFactorSettings";
import { recordPlacement, resetPlacementsForTest } from "./client";
import { DownloadToasts } from "./DownloadToast";

/**
 * the download toast with Move, and the two-factor
 * settings. Screenshots land in .t3/screens/L14.
 */

const SCREENS = "../../../../../.t3/screens/L14";

const placement = (overrides: Partial<DownloadPlacement> = {}): DownloadPlacement => ({
  path: "C:\\Users\\demo\\Wheelhouse Files\\kincaid-electric\\Panel upgrade\\Invoices\\2026-11-17 invoice-1042.pdf",
  client: "kincaid-electric" as DownloadPlacement["client"],
  project: "Panel upgrade",
  kind: "Invoices",
  reason: "origin-client",
  origin: "https://github.com" as DownloadPlacement["origin"],
  placedAt: "2026-11-17T12:00:00.000Z" as DownloadPlacement["placedAt"],
  ...overrides,
});

const SITES: OtpSiteSettings[] = [
  {
    origin: "https://login.buildertrend.test" as OtpSiteSettings["origin"],
    enabled: true,
    order: ["totp", "email", "human"],
    emailSenderDomain: "buildertrend.test",
    emailInbox: null,
    messagePattern: null,
    sms: null,
  },
  {
    origin: "https://app.gohighlevel.com" as OtpSiteSettings["origin"],
    enabled: true,
    order: ["sms", "human"],
    emailSenderDomain: null,
    emailInbox: null,
    messagePattern: null,
    sms: null,
  },
  {
    origin: "https://dashboard.stripe.com" as OtpSiteSettings["origin"],
    enabled: false,
    order: ["totp", "human"],
    emailSenderDomain: null,
    emailInbox: null,
    messagePattern: null,
    sms: null,
  },
];

const calls: Array<{ method: string; input: unknown }> = [];

const installAreas = (sites: OtpSiteSettings[] = SITES) => {
  calls.length = 0;
  let current = [...sites];
  installAreaClient({
    available: true,
    invoke: async <A,>(area: string, method: string, input?: unknown): Promise<A | null> => {
      calls.push({ method, input });
      if (area === "secrets" && method === "listOtpSettings") return current as A;
      if (area === "secrets" && method === "updateOtpSettings") {
        const next = input as OtpSiteSettings;
        current = [...current.filter((entry) => entry.origin !== next.origin), next];
        return undefined as A;
      }
      if (area === "files" && method === "moveDownload") {
        const request = input as {
          path: string;
          intent: { client: string | null; project: string | null; kind: string | null };
        };
        return placement({
          client: request.intent.client as DownloadPlacement["client"],
          project: request.intent.project,
          kind: (request.intent.kind ?? "Invoices") as DownloadPlacement["kind"],
          reason: "intent",
        }) as A;
      }
      return null;
    },
    on: () => () => undefined,
  });
  onTestFinished(() => {
    resetPlacementsForTest();
    installAreaClient(null);
  });
};

/**
 * The fake guest renderer paints page content as DOM in a layer above the page overlay; a real guest
 * is a native surface below it. The toast mounts in the dock here and is pinned to the page's
 * bottom-left corner so the screenshot shows where it sits in the product.
 */
const liftOverlay = () => {
  const style = document.createElement("style");
  style.textContent = ".whf-stack{position:fixed !important;left:252px;bottom:20px;z-index:99999}";
  document.head.append(style);
  return () => style.remove();
};

const openShell = async (slots: NonNullable<Parameters<typeof BrowserShell>[0]["slots"]>) => {
  const lower = liftOverlay();
  onTestFinished(lower);
  const snapshot = createFakeBrowserSnapshot();
  const windowId = snapshot.windows[0]?.id;
  if (!windowId) throw new Error("Fake browser window missing");
  const fake = createFakeSlpBrowserBridge(snapshot);
  const screen = await render(
    <BrowserShell
      windowId={windowId}
      bridge={fake.bridge}
      guestRenderer={visualGuestRenderer}
      slots={slots}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "Browser shell" })).toBeVisible();
  return screen;
};

it("shows where a download went and moves it, teaching a rule by default", async () => {
  await page.viewport(1440, 900);
  installAreas();
  await using screen = await openShell({
    rightDock: (
      <DownloadToasts
        windowId={createFakeBrowserSnapshot().windows[0]!.id}
        itemId={createFakeBrowserSnapshot().items[0]!.id}
      />
    ),
  });
  recordPlacement(
    placement({
      path: "C:\\Users\\demo\\Wheelhouse Files\\Personal\\General\\Exports\\2026-11-17 leads.csv",
      client: null,
      project: null,
      kind: "Exports",
      reason: "mime",
    }),
  );
  recordPlacement(placement());

  await expect.element(screen.getByText("invoice-1042.pdf")).toBeVisible();
  await expect.element(screen.getByText("From the site")).toBeVisible();
  await expect.element(screen.getByText("By file type")).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/download-toast-1440x900.png` });

  (
    screen.getByRole("button", { name: "Move", exact: true }).first().element() as HTMLButtonElement
  ).click();
  const client = screen.getByLabelText("Client");
  await userEvent.clear(client);
  await userEvent.type(client, "westchase-painting");
  await expect
    .element(screen.getByRole("checkbox", { name: "Do this for files like this" }))
    .toBeChecked();
  await page.screenshot({ path: `${SCREENS}/download-move-1440x900.png` });

  (screen.getByRole("button", { name: "Move file" }).element() as HTMLButtonElement).click();
  await expect
    .poll(() => calls.find((call) => call.method === "moveDownload"))
    .toMatchObject({
      input: {
        intent: { client: "westchase-painting", project: "Panel upgrade", kind: "Invoices" },
        teach: true,
      },
    });
  await expect.element(screen.getByText("As asked")).toBeVisible();
});

it("lays the toast out at 1280x800 and 390 wide", async () => {
  installAreas();
  await page.viewport(1280, 800);
  await using screen = await openShell({
    rightDock: (
      <DownloadToasts
        windowId={createFakeBrowserSnapshot().windows[0]!.id}
        itemId={createFakeBrowserSnapshot().items[0]!.id}
      />
    ),
  });
  recordPlacement(placement({ reason: "rule" }));
  await expect.element(screen.getByText("Your rule")).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/download-toast-1280x800.png` });
});

it("lists two-factor sites, reorders sources and adds a site", async () => {
  await page.viewport(1440, 900);
  installAreas();
  await using screen = await openShell({
    rightDock: (
      <div style={{ padding: 16, width: 460 }}>
        <TwoFactorSettings />
      </div>
    ),
  });

  await expect.element(screen.getByText("login.buildertrend.test")).toBeVisible();
  await expect
    .element(screen.getByText("authenticator, then email from buildertrend.test, then ask me"))
    .toBeVisible();
  await expect.element(screen.getByText("Off. Agents ask you instead.")).toBeVisible();

  await userEvent.click(screen.getByText("login.buildertrend.test"));
  await expect
    .element(screen.getByText("Reads the newest code email through Keystone."))
    .toBeVisible();
  await page.screenshot({ path: `${SCREENS}/two-factor-1440x900.png` });

  await userEvent.click(screen.getByRole("button", { name: "Move Email code earlier" }));
  await expect
    .poll(() => calls.filter((call) => call.method === "updateOtpSettings").at(-1))
    .toMatchObject({
      input: { order: ["email", "totp", "human"] },
    });

  await userEvent.click(
    screen.getByRole("switch", { name: "Relay codes for dashboard.stripe.com" }),
  );
  await expect
    .poll(() => calls.filter((call) => call.method === "updateOtpSettings").at(-1))
    .toMatchObject({
      input: { enabled: true },
    });

  await userEvent.type(screen.getByLabelText("Add a site"), "not a site");
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  await expect
    .element(screen.getByText("Use the site's https address, such as login.example.com."))
    .toBeVisible();
  await userEvent.clear(screen.getByLabelText("Add a site"));
  await userEvent.type(screen.getByLabelText("Add a site"), "portal.example.com");
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  await expect.element(screen.getByText("portal.example.com")).toBeVisible();
});

it("lays the two-factor settings out at 1280x800", async () => {
  await page.viewport(1280, 800);
  installAreas();
  await using screen = await openShell({
    rightDock: (
      <div style={{ padding: 16, width: 460 }}>
        <TwoFactorSettings />
      </div>
    ),
  });
  await userEvent.click(screen.getByText("app.gohighlevel.com"));
  await expect.element(screen.getByText("Text message", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: `${SCREENS}/two-factor-1280x800.png` });
});
