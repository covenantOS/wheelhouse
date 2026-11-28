import "@fontsource-variable/inter";
import type {
  AgentActivitySnapshot,
  AgentHandoff,
  BrowserItemId,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../../test/render";
import "~/index.css";
import "./browserShell.css";
import "../../design/prototypes/guestPages.css";
import "../../design/prototypes/prototypes.css";
import { AgentIndicators } from "../agents/AgentIndicators";
import { designGuestRenderer } from "../../design/prototypes/designGuestRenderer";
import { wheelhouseSnapshot } from "../../design/prototypes/wheelhouseFixture";
import { BrowserShell } from "./BrowserShell";
import { LittleArcShell } from "./LittleArcShell";
import { createFakeLittleBrowserSnapshot, createFakeSlpBrowserBridge } from "./fakeBridge";
import type { BrowserShellSlots, ShellPlatformProp } from "./types";

const OUT = "../../../../../../.t3/screens/windows-chrome";
const NATIVE_BUTTONS_MARKER = "wh-native-caption-marker";

function setTheme(theme: "light" | "dark") {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

function markNativeCaptionButtons(height: number) {
  const marker = document.createElement("div");
  marker.className = NATIVE_BUTTONS_MARKER;
  marker.textContent = "native buttons";
  marker.style.cssText = [
    "position:fixed",
    "top:0",
    "right:0",
    "width:138px",
    `height:${height}px`,
    "z-index:999",
    "display:flex",
    "align-items:center",
    "justify-content:center",
    "box-sizing:border-box",
    "border:1px dashed currentColor",
    "font:11px system-ui,sans-serif",
    "opacity:0.6",
    "pointer-events:none",
  ].join(";");
  document.body.append(marker);
  return () => marker.remove();
}

const region = (element: Element | null) =>
  element === null ? null : getComputedStyle(element).getPropertyValue("-webkit-app-region").trim();

const claude = { label: "Claude Code on Lewis", providerKind: null, environmentInitial: "L" };
const activity: AgentActivitySnapshot = {
  leases: [
    {
      leaseId: "lease-harbor" as never,
      itemId: "today-shell" as BrowserItemId,
      tabId: "tab-today-shell",
      mode: "act",
      state: "active",
      principal: {
        _tag: "OutsideClient",
        clientId: "client-1",
        clientName: "Claude Code",
        machine: "Lewis",
        mirrorThreadId: "mirror-1" as never,
      },
      display: claude,
      grantedAt: "2026-11-17T12:00:00.000Z",
      lastAgentInputAt: "2026-11-17T12:00:01.000Z",
      driving: true,
    },
  ],
  backgroundTabs: [],
};
const handoff: AgentHandoff = {
  handoffId: "handoff-1" as never,
  itemId: "today-shell" as BrowserItemId,
  tabId: "tab-today-shell",
  display: claude,
  message: "Sign in to Google, then press Done",
  requestedAt: "2026-11-17T12:00:03.000Z",
};

const noop = () => () => undefined;
const agentBridge = {
  getAgentActivity: async () => activity,
  listPendingAgentRequests: async () => ({ lendRequests: [], handoffs: [handoff] }),
  onAgentActivityChanged: noop,
  onLendRequest: noop,
  onLendRequestSettled: noop,
  onHandoff: noop,
  onHandoffSettled: noop,
  stopLease: async () => undefined,
  stopAgent: async () => undefined,
  stopAllAgents: async () => undefined,
  takeOver: async () => undefined,
  handBack: async () => undefined,
  respondToLendRequest: async () => undefined,
  resolveHandoff: async () => undefined,
} as unknown as SlpBrowserBridge;

const agentSlots: BrowserShellSlots = {
  agentIndicators: ({ activeItemId, titleFor }) => (
    <AgentIndicators activeItemId={activeItemId} titleFor={titleFor} bridge={agentBridge} />
  ),
};

async function mountShell(platform: ShellPlatformProp, slots?: BrowserShellSlots) {
  const snapshot = wheelhouseSnapshot({});
  const fake = createFakeSlpBrowserBridge(snapshot);
  const windowId = snapshot.windows[0]!.id;
  await page.viewport(1440, 900);
  const screen = await render(
    <BrowserShell
      windowId={windowId}
      bridge={fake.bridge}
      guestRenderer={designGuestRenderer}
      platform={platform}
      {...(slots ? { slots } : {})}
    />,
  );
  await vi.waitFor(() =>
    expect(document.querySelector('[data-fake-guest="tab-today-shell"].whg')).not.toBeNull(),
  );
  return { fake, screen };
}

const chromeCalls = (fake: ReturnType<typeof createFakeSlpBrowserBridge>) =>
  fake.calls
    .filter((call) => call.name === "setWindowChrome")
    .map(
      (call) =>
        call.input as {
          frameColor: string;
          symbolColor: string;
          dark: boolean;
        },
    );

it("pushes the space paper and ink to the caption buttons and follows theme and space", async () => {
  setTheme("light");
  const { fake, screen } = await mountShell("win32");
  await vi.waitFor(() => expect(chromeCalls(fake).length).toBeGreaterThan(0));
  const light = chromeCalls(fake).at(-1)!;
  expect(light.frameColor).toMatch(/^#[0-9a-f]{6}$/);
  expect(light.symbolColor).toMatch(/^#[0-9a-f]{6}$/);
  expect(light.dark).toBe(false);

  setTheme("dark");
  await vi.waitFor(() => expect(chromeCalls(fake).at(-1)!.dark).toBe(true));
  const dark = chromeCalls(fake).at(-1)!;
  expect(dark.frameColor).not.toBe(light.frameColor);
  expect(dark.symbolColor).not.toBe(light.symbolColor);

  const before = chromeCalls(fake).length;
  await userEvent.click(screen.getByRole("tab", { name: /^Favor,/ }));
  await vi.waitFor(() => expect(chromeCalls(fake).length).toBeGreaterThan(before));
  expect(chromeCalls(fake).at(-1)!.frameColor).not.toBe(dark.frameColor);

  await screen[Symbol.asyncDispose]();
  setTheme("light");
});

it("makes drag regions with no-drag controls and reserves the caption band on Windows", async () => {
  const { screen } = await mountShell("win32", agentSlots);
  const shell = document.querySelector(".slp-browser-shell")!;
  expect(shell.getAttribute("data-caption-overlay")).toBe("true");
  expect(region(document.querySelector(".slp-sidebar-toolbar"))).toBe("drag");
  for (const control of document.querySelectorAll(
    ".slp-sidebar-toolbar button, .slp-address-pill",
  )) {
    expect(region(control)).toBe("no-drag");
  }
  expect(getComputedStyle(shell, "::before").getPropertyValue("-webkit-app-region").trim()).toBe(
    "drag",
  );
  const strip = document.querySelector(".slp-agent-strip");
  expect(strip).not.toBeNull();
  expect(region(strip)).toBe("drag");
  const stripControls = strip!.querySelectorAll("button");
  expect(stripControls.length).toBeGreaterThan(0);
  for (const control of stripControls) expect(region(control)).toBe("no-drag");
  const main = document.querySelector(".slp-browser-main")!;
  expect(main.getBoundingClientRect().top).toBeGreaterThanOrEqual(40);
  await screen[Symbol.asyncDispose]();
});

it("leaves macOS and Linux title bars as they were", async () => {
  for (const platform of ["darwin", "linux"] as const) {
    const { fake, screen } = await mountShell(platform, agentSlots);
    const shell = document.querySelector(".slp-browser-shell")!;
    expect(shell.getAttribute("data-caption-overlay")).toBe("false");
    expect(region(document.querySelector(".slp-agent-strip"))).not.toBe("drag");
    expect(
      getComputedStyle(shell, "::before").getPropertyValue("-webkit-app-region").trim(),
    ).not.toBe("drag");
    expect(document.querySelector(".slp-browser-main")!.getBoundingClientRect().top).toBeLessThan(
      20,
    );
    expect(chromeCalls(fake)).toEqual([]);
    expect(document.documentElement.classList.contains("wh-mica")).toBe(false);
    await screen[Symbol.asyncDispose]();
  }
});

it("paints translucent only while main reports Mica and falls back to opaque", async () => {
  const snapshot = wheelhouseSnapshot({});
  const fake = createFakeSlpBrowserBridge(snapshot);
  fake.setChromeState({ material: "mica", captionOverlay: true });
  await page.viewport(1440, 900);
  const screen = await render(
    <BrowserShell
      windowId={snapshot.windows[0]!.id}
      bridge={fake.bridge}
      guestRenderer={designGuestRenderer}
      platform="win32"
    />,
  );
  const shell = () => document.querySelector(".slp-browser-shell")!;
  await vi.waitFor(() => expect(shell().getAttribute("data-window-material")).toBe("mica"));
  expect(document.documentElement.classList.contains("wh-mica")).toBe(true);
  expect(getComputedStyle(document.body).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(getComputedStyle(shell()).backgroundImage).toBe("none");
  const tint = getComputedStyle(shell()).backgroundColor;
  expect(tint).not.toBe("rgba(0, 0, 0, 0)");
  expect(tint).not.toMatch(/\b1\)$/);

  fake.setChromeState({ material: "solid", captionOverlay: true });
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(shell().getAttribute("data-window-material")).toBe("solid"));
  expect(document.documentElement.classList.contains("wh-mica")).toBe(false);
  expect(getComputedStyle(shell()).backgroundImage).not.toBe("none");

  vi.spyOn(fake.bridge, "setWindowChrome").mockRejectedValue(new Error("main unavailable"));
  window.dispatchEvent(new Event("focus"));
  expect(shell().getAttribute("data-window-material")).toBe("solid");
  await screen[Symbol.asyncDispose]();
});

it("keeps Little Arc's header clear of the caption buttons on Windows", async () => {
  const snapshot = createFakeLittleBrowserSnapshot();
  const fake = createFakeSlpBrowserBridge(snapshot);
  await page.viewport(1440, 900);
  const screen = await render(
    <LittleArcShell
      windowId={snapshot.windows[0]!.id}
      bridge={fake.bridge}
      guestRenderer={designGuestRenderer}
      platform="win32"
    />,
  );
  await expect.element(screen.getByRole("combobox", { name: "Open in space" })).toBeVisible();
  expect(document.querySelector('[aria-label="Close Little Arc"]')).toBeNull();
  const chrome = document.querySelector(".slp-little-chrome")!;
  expect(Number.parseFloat(getComputedStyle(chrome).paddingRight)).toBeGreaterThanOrEqual(146);
  expect(region(chrome)).toBe("drag");
  expect(region(document.querySelector(".slp-open-in-space select"))).toBe("no-drag");
  await vi.waitFor(() => expect(chromeCalls(fake).length).toBeGreaterThan(0));
  await screen[Symbol.asyncDispose]();
});

it.each([
  ["light", "main", undefined],
  ["dark", "main", undefined],
  ["light", "agent-strip", agentSlots],
  ["dark", "agent-strip", agentSlots],
] as const)("captures the Windows title bar %s %s at 1440x900", async (theme, name, slots) => {
  setTheme(theme);
  const { screen } = await mountShell("win32", slots);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-fake-guest="tab-today-shell"].whg')).not.toBeNull(),
  );
  if (name === "agent-strip") {
    await vi.waitFor(() => expect(document.querySelector(".slp-agent-strip")).not.toBeNull());
  }
  for (const animation of document.getAnimations()) {
    const end = animation.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && Number.isFinite(end)) animation.finish();
  }
  const removeMarker = markNativeCaptionButtons(40);
  await page.screenshot({ path: `${OUT}/${name}-${theme}-1440x900.png` });
  removeMarker();
  await screen[Symbol.asyncDispose]();
  setTheme("light");
});

it("captures Little Arc's title bar on Windows", async () => {
  setTheme("light");
  const snapshot = createFakeLittleBrowserSnapshot();
  const fake = createFakeSlpBrowserBridge(snapshot);
  await page.viewport(1440, 900);
  const screen = await render(
    <LittleArcShell
      windowId={snapshot.windows[0]!.id}
      bridge={fake.bridge}
      guestRenderer={designGuestRenderer}
      platform="win32"
    />,
  );
  await expect.element(screen.getByRole("combobox", { name: "Open in space" })).toBeVisible();
  const removeMarker = markNativeCaptionButtons(48);
  await page.screenshot({ path: `${OUT}/little-light-1440x900.png` });
  removeMarker();
  await screen[Symbol.asyncDispose]();
});
