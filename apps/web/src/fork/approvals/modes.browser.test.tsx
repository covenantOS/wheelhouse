import "@fontsource-variable/inter";
import type {
  ApprovalGrant,
  ApprovalRequest,
  ListApprovalsResult,
  PeopleRecipientKind,
} from "@t3tools/contracts";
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

const modeGrant = (mode: "allow-everything" | "yolo") =>
  ({
    id: `grant-${mode}`,
    effect: "allow",
    agent: { _tag: "AllAgents" },
    site: { _tag: "AllSites" },
    coverage: { _tag: "Mode", mode },
    window: { _tag: "Always" },
    createdAt: "2026-11-17T10:00:00.000Z",
    createdOn: "browser",
    revokedAt: null,
  }) as unknown as ApprovalGrant;

const GRANTS: Record<string, ReadonlyArray<ApprovalGrant>> = {
  ask: [],
  everything: [modeGrant("allow-everything")],
  yolo: [modeGrant("yolo")],
};

const peopleRequest = (
  recipient: PeopleRecipientKind,
  confirm: boolean,
  summary = `Click "Send" to ${recipient}`,
): ApprovalRequest => {
  const base = DEMO_APPROVAL_REQUESTS[0]!;
  return {
    ...base,
    id: `req-${recipient}-${confirm ? "confirm" : "card"}` as ApprovalRequest["id"],
    recipient,
    confirm,
    offeredWindows: [],
    action: {
      ...base.action,
      toolName: "browser_act",
      operation: "click",
      risk: "people",
      preview: {
        summary,
        recipients: [],
        body: "Hi, the quote is attached.",
        amount: null,
        target: null,
      },
    },
  };
};

async function renderOverlay(mode: string, pending: ReadonlyArray<ApprovalRequest>) {
  const listed = {
    ...EMPTY_APPROVALS,
    grants: GRANTS[mode]!,
    pending,
  } satisfies ListApprovalsResult;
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
  const screen = await render(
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
  return {
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      resetApprovalsStore();
      installAreaClient(null);
      vi.unstubAllGlobals();
    },
  };
}

it.each(["ask", "everything", "yolo"] as const)(
  "shows a card for every pending message to a customer, an unknown recipient and the team in %s",
  async (mode) => {
    await using _screen = await renderOverlay(mode, [
      peopleRequest("customer", false),
      peopleRequest("unknown", false),
      peopleRequest("team", false),
    ]);
    await vi.waitFor(() => expect(document.querySelectorAll(".whp-request")).toHaveLength(3));
    expect(document.querySelector(".whp-count")?.textContent).toBe("3");
    for (const recipient of ["customer", "unknown", "team"]) {
      expect(
        document.querySelector(`[data-request="req-${recipient}-card"]`)?.textContent,
      ).toContain("Message to a person");
    }
    expect(document.querySelector(".wha-confirm")).toBeNull();
  },
);

it("sends a YOLO customer message to the confirm strip and every other message to a card", async () => {
  await using _screen = await renderOverlay("yolo", [
    peopleRequest("customer", true),
    peopleRequest("unknown", false),
  ]);
  await vi.waitFor(() => expect(document.querySelector(".wha-confirm")).not.toBeNull());
  expect(document.querySelectorAll(".whp-request")).toHaveLength(1);
  expect(document.querySelector('[data-request="req-unknown-card"]')).not.toBeNull();
  expect(document.querySelector('[data-request="req-customer-confirm"]')).toBeNull();
});
