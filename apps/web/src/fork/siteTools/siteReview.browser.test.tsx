import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { SiteEndpoint, SiteEndpointReview } from "@t3tools/contracts";

import { render } from "../../../test/render";
import "~/index.css";
import "../browser/shell/browserShell.css";
import { BrowserShell } from "../browser/shell/BrowserShell";
import { createFakeBrowserSnapshot, createFakeSlpBrowserBridge } from "../browser/shell/fakeBridge";
import { visualGuestRenderer } from "../browser/shell/fakeGuestRenderer";
import { installAreaClient } from "../history/areaClient";
import { SiteReview } from "./SiteReview";

const SCREENS = "../../../../../.t3/screens/L11";
const ORIGIN = "https://app.gohighlevel.com";

const endpoint = (over: Partial<SiteEndpoint>): SiteEndpoint => ({
  id: "ep_1" as SiteEndpoint["id"],
  origin: ORIGIN as SiteEndpoint["origin"],
  name: "gohighlevel.listContacts" as SiteEndpoint["name"],
  description: "",
  method: "GET",
  pathTemplate: "/v2/locations/{locationId}/contacts" as SiteEndpoint["pathTemplate"],
  querySchema: null,
  bodySchema: null,
  responseSchema: null,
  headers: [],
  risk: "submit",
  riskOverriddenByWill: false,
  verification: { status: "unverified", verifiedAt: null },
  observedCount: 12,
  updatedAt: "2026-11-17T12:00:00.000Z" as SiteEndpoint["updatedAt"],
  ...over,
});

const initialReviews = (): SiteEndpointReview[] => [
  {
    endpoint: endpoint({
      id: "ep_opps" as SiteEndpoint["id"],
      name: "gohighlevel.listRoot" as SiteEndpoint["name"],
      pathTemplate: "/v2/{w-3fa2c1d8}/{pipelineId}/{w-91be04aa}" as SiteEndpoint["pathTemplate"],
    }),
    unnamed: [
      { placeholder: "{w-3fa2c1d8}", kind: "segment", where: ["path"] },
      { placeholder: "{w-91be04aa}", kind: "segment", where: ["path"] },
      { placeholder: "{k-5c0d77e2}", kind: "key", where: ["query"] },
      { placeholder: "{k-a19f3b60}", kind: "key", where: ["response"] },
    ],
    markedRead: false,
    fields: [],
    disclosure: null,
  },
  {
    endpoint: endpoint({ risk: "read" }),
    unnamed: [],
    markedRead: true,
    fields: [
      { path: "contacts[].firstName", type: "string" },
      { path: "contacts[].lastName", type: "string" },
      { path: "contacts[].email", type: "string" },
      { path: "contacts[].tags[]", type: "string" },
      { path: "meta.total", type: "integer" },
    ],
    disclosure: [
      { path: "contacts[].firstName", type: "string" },
      { path: "contacts[].lastName", type: "string" },
      { path: "meta.total", type: "integer" },
    ],
  },
  {
    endpoint: endpoint({
      id: "ep_note" as SiteEndpoint["id"],
      name: "gohighlevel.createNote" as SiteEndpoint["name"],
      method: "POST",
      pathTemplate: "/v2/contacts/{contactId}/notes" as SiteEndpoint["pathTemplate"],
    }),
    unnamed: [],
    markedRead: false,
    fields: [{ path: "note.id", type: "string" }],
    disclosure: null,
  },
  {
    endpoint: endpoint({
      id: "ep_msgs" as SiteEndpoint["id"],
      name: "gohighlevel.listMessages" as SiteEndpoint["name"],
      pathTemplate: "/v2/conversations/{conversationId}/messages" as SiteEndpoint["pathTemplate"],
    }),
    unnamed: [],
    markedRead: false,
    fields: [
      { path: "messages[].direction", type: "string" },
      { path: "messages[].dateAdded", type: "string" },
    ],
    disclosure: null,
  },
];

const calls: Array<{ method: string; input: unknown }> = [];

const installReviewArea = (): Disposable => {
  calls.length = 0;
  let reviews = initialReviews();
  installAreaClient({
    available: true,
    invoke: async <A,>(area: string, method: string, input?: unknown): Promise<A | null> => {
      calls.push({ method, input });
      if (area !== "siteTools") return null;
      if (method === "review") return reviews as A;
      if (method === "nameWord") {
        const { placeholder, word } = input as { placeholder: string; word: string };
        const expected: Record<string, string> = {
          "{w-3fa2c1d8}": "opportunities",
          "{w-91be04aa}": "stages",
        };
        if (expected[placeholder] !== word) return { ok: false, reason: "mismatch" } as A;
        reviews = reviews.map((review) =>
          review.endpoint.id !== "ep_opps"
            ? review
            : {
                ...review,
                endpoint: {
                  ...review.endpoint,
                  pathTemplate: review.endpoint.pathTemplate.replace(
                    placeholder,
                    word,
                  ) as SiteEndpoint["pathTemplate"],
                },
                unnamed: review.unnamed.filter((part) => part.placeholder !== placeholder),
              },
        );
        return { ok: true, renamed: 1 } as A;
      }
      if (method === "markRead") {
        const { endpointId, marked } = input as { endpointId: string; marked: boolean };
        reviews = reviews.map((review) =>
          review.endpoint.id === endpointId ? { ...review, markedRead: marked } : review,
        );
        return { ok: true } as A;
      }
      if (method === "setDisclosure") {
        const { endpointId, fields } = input as {
          endpointId: string;
          fields: SiteEndpointReview["disclosure"];
        };
        reviews = reviews.map((review) =>
          review.endpoint.id === endpointId ? { ...review, disclosure: fields } : review,
        );
        return { ok: true } as A;
      }
      return null;
    },
    on: () => () => undefined,
  });
  return { [Symbol.dispose]: () => installAreaClient(null) };
};

/**
 * The fake guest renderer paints page content as DOM above the page overlay; a real guest is a
 * native surface below it. The review mounts in the dock here and is pinned to the page card's
 * bottom-right corner, where the chip opens it in the product.
 */
const liftOverlay = (): Disposable => {
  const style = document.createElement("style");
  style.textContent =
    ".whs-review{position:fixed !important;right:19px !important;bottom:19px !important;z-index:99999}";
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const settled = () => expect.poll(() => document.getAnimations().length).toBe(0);

const openShell = async () => {
  const snapshot = createFakeBrowserSnapshot();
  const windowId = snapshot.windows[0]?.id;
  if (!windowId) throw new Error("Fake browser window missing");
  const fake = createFakeSlpBrowserBridge(snapshot);
  const screen = await render(
    <BrowserShell
      windowId={windowId}
      bridge={fake.bridge}
      guestRenderer={visualGuestRenderer}
      slots={{ rightDock: <SiteReview origin={ORIGIN} onClose={() => undefined} /> }}
    />,
  );
  await expect.element(screen.getByRole("dialog", { name: "Site tools" })).toBeVisible();
  return screen;
};

it("names route words, refuses a wrong name and opens the unnamed endpoint first", async () => {
  await page.viewport(1440, 900);
  using _area = installReviewArea();
  using _lift = liftOverlay();
  await using screen = await openShell();
  await expect.element(screen.getByText("Name 2 parts")).toBeVisible();
  await expect.element(screen.getByLabelText("Name part 2 of the route")).toBeVisible();
  await settled();
  await page.screenshot({ path: `${SCREENS}/review-unnamed-1440x900.png` });

  await userEvent.type(screen.getByLabelText("Name part 2 of the route"), "deals{Enter}");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("That isn't the word the site sent.");
  await page.screenshot({ path: `${SCREENS}/review-wrong-name-1440x900.png` });

  await userEvent.clear(screen.getByLabelText("Name part 2 of the route"));
  await userEvent.type(screen.getByLabelText("Name part 2 of the route"), "opportunities{Enter}");
  await expect.element(screen.getByText("Name 1 part")).toBeVisible();
  expect(calls.filter((call) => call.method === "nameWord").at(-1)).toMatchObject({
    input: { origin: ORIGIN, placeholder: "{w-3fa2c1d8}", word: "opportunities" },
  });
});

it("marks a GET read and picks the fields agents see", async () => {
  await page.viewport(1280, 800);
  using _area = installReviewArea();
  using _lift = liftOverlay();
  await using screen = await openShell();
  await userEvent.click(screen.getByRole("button", { name: /gohighlevel\.listRoot/ }));
  await userEvent.click(screen.getByRole("button", { name: /gohighlevel\.listMessages/ }));
  await userEvent.click(screen.getByRole("switch", { name: /Only reads/ }));
  await expect
    .poll(() => calls.find((call) => call.method === "markRead"))
    .toMatchObject({
      input: { endpointId: "ep_msgs", marked: true },
    });
  await userEvent.click(screen.getByRole("checkbox", { name: /messages\[\]\.direction/ }));
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await expect
    .poll(() => calls.find((call) => call.method === "setDisclosure"))
    .toMatchObject({
      input: { endpointId: "ep_msgs", fields: [{ path: "messages[].direction", type: "string" }] },
    });
  await userEvent.click(screen.getByRole("button", { name: /gohighlevel\.listContacts/ }));
  await expect.element(screen.getByRole("checkbox", { name: /meta\.total/ })).toBeChecked();
  await settled();
  await page.screenshot({ path: `${SCREENS}/review-disclosure-1280x800.png` });
  await page.viewport(1440, 900);
  await settled();
  await page.screenshot({ path: `${SCREENS}/review-disclosure-1440x900.png` });
});
