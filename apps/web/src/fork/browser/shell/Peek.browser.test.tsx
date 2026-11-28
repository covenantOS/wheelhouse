import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../../test/render";
import "~/index.css";
import { BrowserShell } from "./BrowserShell";
import { createFakeBrowserSnapshot, createFakeSlpBrowserBridge } from "./fakeBridge";
import { fakeGuestRenderer } from "./fakeGuestRenderer";
import "./browserShell.css";

it("expands Peek without replacing its guest, then Escape dismisses a new Peek", async () => {
  const snapshot = createFakeBrowserSnapshot();
  const windowId = snapshot.windows[0]?.id;
  const previousItemId = snapshot.windows[0]?.activeItemId;
  if (!windowId || !previousItemId) throw new Error("Fake browser window missing");
  const fake = createFakeSlpBrowserBridge(snapshot);
  await using screen = await render(
    <BrowserShell windowId={windowId} bridge={fake.bridge} guestRenderer={fakeGuestRenderer} />,
  );
  await expect.element(screen.getByRole("region", { name: "Favorites" })).toBeVisible();

  const openPeek = () =>
    act(async () => {
      fake.emit("openRequest", {
        windowId,
        url: "https://www.electronjs.org/docs/latest/api/web-contents",
        disposition: "peek",
        sourceItemId: previousItemId,
        profileId: "default",
      });
    });
  await openPeek();
  await expect.element(screen.getByRole("dialog", { name: /Peek:/ })).toBeVisible();
  const peekItemId = fake.readSnapshot().windows[0]?.activeItemId;
  const live = fake.readSnapshot().live.find((state) => state.itemId === peekItemId);
  expect(live?.tabId).toBeTruthy();
  const peekItem = fake.readSnapshot().items.find((item) => item.id === peekItemId);
  const today = screen.getByRole("region", { name: "Today" }).query();
  expect(today?.textContent).not.toContain(peekItem?.title);
  const peekLayer = document.querySelector(".slp-peek-layer");
  expect(peekLayer && getComputedStyle(peekLayer).zIndex).toBe("50");
  const guestBefore = document.querySelector(`[data-fake-guest="${live?.tabId}"]`);
  expect(guestBefore).not.toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Expand" }));
  expect(screen.getByRole("dialog", { name: /Peek:/ }).query()).toBeNull();
  expect(fake.readSnapshot().windows[0]?.activeItemId).toBe(peekItemId);
  const guestAfter = document.querySelector(`[data-fake-guest="${live?.tabId}"]`);
  expect(guestAfter).toBe(guestBefore);
  expect(fake.readSnapshot().items.some((item) => item.id === peekItemId)).toBe(true);

  await openPeek();
  await expect.element(screen.getByRole("dialog", { name: /Peek:/ })).toBeVisible();
  const secondPeekItemId = fake.readSnapshot().windows[0]?.activeItemId;
  const secondTabId = fake
    .readSnapshot()
    .live.find((state) => state.itemId === secondPeekItemId)?.tabId;
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(screen.getByRole("dialog", { name: /Peek:/ }).query()).toBeNull());
  await vi.waitFor(() => expect(fake.readSnapshot().windows[0]?.activeItemId).toBe(peekItemId));
  expect(fake.readSnapshot().items.some((item) => item.id === secondPeekItemId)).toBe(false);
  expect(document.querySelector(`[data-fake-guest="${secondTabId}"]`)).toBeNull();
});
