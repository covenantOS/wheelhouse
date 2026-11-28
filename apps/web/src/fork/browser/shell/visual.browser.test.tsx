import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../../test/render";
import "~/index.css";
import { BrowserShell } from "./BrowserShell";
import { LittleArcShell } from "./LittleArcShell";
import {
  createFakeBrowserSnapshot,
  createFakeLittleBrowserSnapshot,
  createFakeSlpBrowserBridge,
} from "./fakeBridge";
import { visualGuestRenderer } from "./fakeGuestRenderer";
import "./browserShell.css";

it("captures browser chrome at desktop and compact sizes", async () => {
  const snapshot = createFakeBrowserSnapshot();
  const windowId = snapshot.windows[0]?.id;
  if (!windowId) throw new Error("Fake browser window missing");
  const fake = createFakeSlpBrowserBridge(snapshot);
  await page.viewport(1280, 800);
  await using screen = await render(
    <BrowserShell windowId={windowId} bridge={fake.bridge} guestRenderer={visualGuestRenderer} />,
  );
  await expect.element(screen.getByRole("button", { name: "Browser shell" })).toBeVisible();
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-fake-guest="tab-today-shell"]')?.getBoundingClientRect().width,
    ).toBeGreaterThan(700),
  );
  await page.screenshot({ path: "../../../../../../.t3/screens/L2/browser-1280x800.png" });

  await page.viewport(800, 600);
  await vi.waitFor(() => expect(window.innerWidth).toBe(800));
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-fake-guest="tab-today-shell"]')?.getBoundingClientRect().width,
    ).toBeLessThan(650),
  );
  await page.screenshot({ path: "../../../../../../.t3/screens/L2/browser-800x600.png" });
});

it("captures Peek and the command bar", async () => {
  const snapshot = createFakeBrowserSnapshot();
  const windowId = snapshot.windows[0]?.id;
  if (!windowId) throw new Error("Fake browser window missing");
  const fake = createFakeSlpBrowserBridge(snapshot);
  await page.viewport(1280, 800);
  await using screen = await render(
    <BrowserShell windowId={windowId} bridge={fake.bridge} guestRenderer={visualGuestRenderer} />,
  );
  await expect.element(screen.getByRole("region", { name: "Favorites" })).toBeVisible();
  await act(async () =>
    fake.emit("openRequest", {
      windowId,
      url: "https://www.electronjs.org/docs/latest/api/web-contents",
      disposition: "peek",
      sourceItemId: snapshot.windows[0]?.activeItemId ?? null,
      profileId: "default",
    }),
  );
  await expect.element(screen.getByRole("dialog", { name: /Peek:/ })).toBeVisible();
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-fake-url*="web-contents"]')?.getBoundingClientRect().width,
    ).toBeGreaterThan(700),
  );
  await expect.element(screen.getByRole("button", { name: "Expand" })).toBeVisible();
  await page.screenshot({ path: "../../../../../../.t3/screens/L2/peek-1280x800.png" });
  await page.screenshot({ path: "../../../../../../.t3/screens/L2/peek-1280x800.png" });
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() =>
    expect(fake.readSnapshot().windows[0]?.activeItemId).toBe(snapshot.windows[0]?.activeItemId),
  );
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect.element(screen.getByRole("dialog", { name: "Commands" })).toBeVisible();
  await userEvent.type(screen.getByRole("textbox", { name: "Type a command" }), "split");
  await page.screenshot({ path: "../../../../../../.t3/screens/L2/command-bar-1280x800.png" });
});

it("captures Little Arc at both sizes", async () => {
  const snapshot = createFakeLittleBrowserSnapshot();
  const windowId = snapshot.windows[0]?.id;
  if (!windowId) throw new Error("Fake Little window missing");
  const fake = createFakeSlpBrowserBridge(snapshot);
  await page.viewport(1280, 800);
  await using screen = await render(
    <LittleArcShell windowId={windowId} bridge={fake.bridge} guestRenderer={visualGuestRenderer} />,
  );
  await expect.element(screen.getByRole("combobox", { name: "Open in space" })).toBeVisible();
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-fake-guest="tab-today-electron"]')?.getBoundingClientRect()
        .width,
    ).toBe(1280),
  );
  await page.screenshot({ path: "../../../../../../.t3/screens/L2/little-1280x800.png" });
  await page.viewport(800, 600);
  await vi.waitFor(() => expect(window.innerWidth).toBe(800));
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-fake-guest="tab-today-electron"]')?.getBoundingClientRect()
        .width,
    ).toBe(800),
  );
  await page.screenshot({ path: "../../../../../../.t3/screens/L2/little-800x600.png" });
});
