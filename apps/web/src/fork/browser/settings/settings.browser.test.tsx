import "@fontsource-variable/inter";
import { DEFAULT_APPROVAL_SETTINGS } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../../test/render";
import "~/index.css";
import "../shell/browserShell.css";
import "../../design/skin.css";
import { resetApprovalsStore } from "../../approvals/client";
import { installAreaClient } from "../../history/areaClient";
import { createFakeSlpBrowserBridge } from "../shell/fakeBridge";
import { wheelhouseSnapshot } from "../../design/prototypes/wheelhouseFixture";
import { SlpBrowserSettingsSections } from "./SlpBrowserSettingsSections";

const yoloGrant = {
  id: "grant-yolo",
  effect: "allow",
  agent: { _tag: "AllAgents" },
  site: { _tag: "AllSites" },
  coverage: { _tag: "Mode", mode: "yolo" },
  window: { _tag: "Always" },
  createdAt: "2026-11-17T10:00:00.000Z",
  createdOn: "browser",
  revokedAt: null,
};

it("shows approvals and two-factor under Settings > Agents and revokes a live grant", async () => {
  using _cleanup = {
    [Symbol.dispose]: () => {
      resetApprovalsStore();
      installAreaClient(null);
      vi.unstubAllGlobals();
    },
  };
  resetApprovalsStore();
  const calls: Array<{ readonly area: string; readonly method: string; readonly input: unknown }> =
    [];
  let grants: ReadonlyArray<typeof yoloGrant> = [yoloGrant];
  installAreaClient({
    available: true,
    invoke: async <A,>(area: string, method: string, input?: unknown) => {
      calls.push({ area, method, input });
      if (area === "approvals" && method === "revoke") grants = [];
      if (area === "approvals" && method === "list") {
        return { grants, pending: [], settings: DEFAULT_APPROVAL_SETTINGS } as A;
      }
      if (area === "secrets" && method === "listOtpSettings") return [] as A;
      return undefined as A;
    },
    on: () => () => undefined,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(new ReadableStream<Uint8Array>(), {
          headers: { "content-type": "application/x-ndjson" },
        }),
    ),
  );
  const fake = createFakeSlpBrowserBridge(wheelhouseSnapshot({}));
  vi.stubGlobal("desktopBridge", { ...window.desktopBridge, slpBrowser: fake.bridge });

  await page.viewport(414, 900);
  await using _screen = await render(<SlpBrowserSettingsSections />);

  await expect.element(page.getByRole("heading", { name: "Agents" })).toBeVisible();
  await expect.element(page.getByText("YOLO and messages to people")).toBeVisible();
  const label = page.getByText("YOLO and messages to people").element();
  expect(label.getBoundingClientRect().width).toBeGreaterThan(120);
  await expect.element(page.getByText("One click before customers")).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Two-factor" })).toBeVisible();
  await expect.element(page.getByText("YOLO", { exact: true })).toBeVisible();

  await page
    .getByRole("list", { name: "Approvals" })
    .getByRole("button", { name: "Revoke" })
    .click();
  await vi.waitFor(() => {
    expect(calls).toContainEqual({
      area: "approvals",
      method: "revoke",
      input: { grantId: "grant-yolo" },
    });
  });
  await vi.waitFor(() => expect(document.querySelector("[data-grant-id='grant-yolo']")).toBeNull());
});
