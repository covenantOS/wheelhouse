import "@fontsource-variable/inter";
import type { ApprovalGrant, ListApprovalsResult } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "~/index.css";
import "../browser/shell/browserShell.css";
import "../design/skin.css";
import "../design/prototypes/guestPages.css";
import { BrowserShell } from "../browser/shell/BrowserShell";
import { createFakeSlpBrowserBridge } from "../browser/shell/fakeBridge";
import { designGuestRenderer } from "../design/prototypes/designGuestRenderer";
import { wheelhouseSnapshot } from "../design/prototypes/wheelhouseFixture";
import { installAreaClient } from "../history/areaClient";
import { renderForkPageOverlays, renderForkSlot } from "../slots";
import { resetApprovalsStore } from "./client";
import { DEMO_APPROVAL_REQUESTS, EMPTY_APPROVALS } from "./model";
import { contribution } from "./index";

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
} as unknown as ApprovalGrant;

const listed = {
  ...EMPTY_APPROVALS,
  grants: [yoloGrant],
  pending: DEMO_APPROVAL_REQUESTS.slice(0, 1),
} satisfies ListApprovalsResult;

it("keeps the YOLO strip above the page card and the sheet over it", async () => {
  using _cleanup = {
    [Symbol.dispose]: () => {
      resetApprovalsStore();
      installAreaClient(null);
      vi.unstubAllGlobals();
    },
  };
  resetApprovalsStore();
  installAreaClient({
    available: true,
    invoke: async <A,>(area: string, method: string) =>
      (area === "approvals" && method === "list" ? listed : undefined) as A,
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
  await page.viewport(1440, 900);
  const snapshot = wheelhouseSnapshot({});
  const fake = createFakeSlpBrowserBridge(snapshot);
  const windowId = snapshot.windows[0]!.id;
  const contributions = [contribution];
  await using _screen = await render(
    <div>
      <BrowserShell
        windowId={windowId}
        bridge={fake.bridge}
        guestRenderer={designGuestRenderer}
        slots={{
          statusStrip: renderForkSlot(contributions, "statusStrip", { windowId }),
          pageOverlay: (itemId) => renderForkPageOverlays(contributions, { windowId, itemId }),
        }}
      />
    </div>,
  );

  await expect.element(page.getByText("YOLO is on")).toBeVisible();
  const strip = document.querySelector<HTMLElement>("[data-approval-mode='yolo']")!;
  expect(strip.closest(".slp-status-strip-mount")).not.toBeNull();
  expect(strip.closest(".slp-content-area")).toBeNull();
  expect(strip.closest(".slp-page-overlay")).toBeNull();
  expect(document.querySelector(".slp-content-area [data-approval-mode]")).toBeNull();

  const surface = document.querySelector<HTMLElement>(".slp-main-surface")!;
  expect(strip.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    surface.getBoundingClientRect().top,
  );

  await vi.waitFor(() =>
    expect(document.querySelector(".wha-window-chrome-layer .wha-sheet")).not.toBeNull(),
  );
  expect(document.querySelector(".slp-status-strip-mount .wha-sheet")).toBeNull();
  expect(document.querySelector(".slp-page-overlay .wha-sheet")).toBeNull();

  const layer = document.querySelector<HTMLElement>(".wha-window-chrome-layer")!;
  const anchor = document.querySelector<HTMLElement>(".wha-overlay-anchor")!;
  expect(layer.parentElement).toBe(document.body);
  expect(layer.getBoundingClientRect().toJSON()).toEqual(anchor.getBoundingClientRect().toJSON());
  const card = document.querySelector<HTMLElement>(".whp-request")!.getBoundingClientRect();
  const hit = document.elementFromPoint(card.x + card.width / 2, card.y + card.height / 2);
  expect(hit?.closest(".whp-request")).not.toBeNull();
});
