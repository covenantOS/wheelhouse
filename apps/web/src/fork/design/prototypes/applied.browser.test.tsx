import "@fontsource-variable/inter";
import type {
  AgentActivitySnapshot,
  AgentHandoff,
  AgentLendRequest,
  BrowserItemId,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../../test/render";
import "~/index.css";
import "../../browser/shell/browserShell.css";
import "./guestPages.css";
import "./prototypes.css";
import { AgentIndicators, PageAgentRing } from "../../browser/agents/AgentIndicators";
import { AgentsPill } from "../../browser/agents/AgentsPill";
import { TabAgentBadge } from "../../browser/agents/TabAgentBadge";
import { AgentPanelView } from "../../browser/panel/AgentPanelView";
import { BrowserShell } from "../../browser/shell/BrowserShell";
import type { BrowserShellSlots } from "../../browser/shell/types";
import { createFakeSlpBrowserBridge } from "../../browser/shell/fakeBridge";
import { RunChecklist, ThreadSample } from "./AgentRunPanel";
import { AgentStage } from "./AgentStage";
import type { AgentCursorHandle } from "../primitives/AgentGlow";
import { designGuestRenderer } from "./designGuestRenderer";
import { wheelhouseSnapshot, type FixtureOptions } from "./wheelhouseFixture";

type Theme = "light" | "dark";
type Size = readonly [number, number];

const OUT = "../../../../../../.t3/screens/design-applied/after";
const FRAMES = "__screenshots__/applied-frames";
const WIDE: Size = [1440, 900];
const LAPTOP: Size = [1280, 800];
const pad = (value: number) => String(value).padStart(2, "0");
const label = (size: Size) => `${size[0]}x${size[1]}`;

function setTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

async function guestShown(itemId = "today-shell") {
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-fake-guest="tab-${itemId}"].whg`)).not.toBeNull(),
  );
}

function seekAll(time: number) {
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = time;
  }
}

function finishAll() {
  for (const animation of document.getAnimations()) {
    const end = animation.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && Number.isFinite(end)) animation.finish();
    else {
      animation.pause();
      animation.currentTime = 600;
    }
  }
}

async function scrub(name: string, times: readonly number[]) {
  for (const [index, time] of times.entries()) {
    seekAll(time);
    await page.screenshot({ path: `${FRAMES}/${name}/${pad(index)}.png` });
  }
}

const ramp = (totalMs: number, steps: number) =>
  Array.from({ length: steps + 1 }, (_, index) => Math.round((totalMs * index) / steps));

async function transitionsRunning() {
  await vi.waitFor(() =>
    expect(document.getAnimations().some((animation) => animation instanceof CSSTransition)).toBe(
      true,
    ),
  );
}

async function mountShell(
  options: FixtureOptions & { readonly size: Size; readonly slots?: BrowserShellSlots },
) {
  const snapshot = wheelhouseSnapshot(options);
  const fake = createFakeSlpBrowserBridge(snapshot);
  const windowId = snapshot.windows[0]!.id;
  await page.viewport(options.size[0], options.size[1]);
  const screen = await render(
    <BrowserShell
      windowId={windowId}
      bridge={fake.bridge}
      guestRenderer={designGuestRenderer}
      {...(options.slots ? { slots: options.slots } : {})}
    />,
  );
  await guestShown(options.activeItem ?? "today-shell");
  return { fake, windowId, screen, snapshot };
}

it.each([
  ["light", WIDE],
  ["light", LAPTOP],
  ["dark", WIDE],
  ["dark", LAPTOP],
] as const)("main window %s %j", async (theme, size) => {
  setTheme(theme);
  const { screen } = await mountShell({ size });
  finishAll();
  await page.screenshot({ path: `${OUT}/main-${theme}-${label(size)}.png` });
  await screen[Symbol.asyncDispose]();
  setTheme("light");
});

it("space switch through the real switcher", async () => {
  const { screen } = await mountShell({ size: WIDE });
  await userEvent.click(screen.getByRole("tab", { name: /^Favor,/ }));
  await vi.waitFor(() => expect(document.documentElement.dataset.whSwipe).toBe("next"));
  await vi.waitFor(() =>
    expect(
      document
        .getAnimations()
        .some((animation) =>
          String((animation.effect as KeyframeEffect | null)?.pseudoElement).includes(
            "wh-space-page",
          ),
        ),
    ).toBe(true),
  );
  await scrub("space-switch", ramp(404, 12));
  seekAll(80);
  await page.screenshot({ path: `${OUT}/space-switch-mid-1440x900.png` });
  finishAll();
  await vi.waitFor(() => expect(document.documentElement.dataset.whSwipe).toBeUndefined());
  await screen[Symbol.asyncDispose]();
});

it.each([[WIDE], [LAPTOP]] as const)("peek open, expand and close %j", async (size) => {
  const { fake, windowId, screen, snapshot } = await mountShell({ size });
  const open = () =>
    act(async () =>
      fake.emit("openRequest", {
        windowId,
        url: "https://business.example/harbor-line/reviews?peek=1",
        disposition: "peek",
        sourceItemId: snapshot.windows[0]?.activeItemId ?? null,
        profileId: "default",
      }),
    );
  await open();
  await expect.element(screen.getByRole("dialog", { name: /Peek:/ })).toBeVisible();
  await transitionsRunning();
  if (size === WIDE) await scrub("peek-open", ramp(392, 10));
  finishAll();
  await page.screenshot({ path: `${OUT}/peek-${label(size)}.png` });
  if (size === WIDE) {
    await userEvent.click(screen.getByRole("button", { name: "Expand" }));
    await transitionsRunning();
    await scrub("peek-expand", ramp(260, 8));
    finishAll();
    await page.screenshot({ path: `${OUT}/peek-expanded-1440x900.png` });
  }
  await screen[Symbol.asyncDispose]();
});

it.each([[WIDE], [LAPTOP]] as const)("split created from the sidebar %j", async (size) => {
  const { screen } = await mountShell({ size });
  await userEvent.hover(screen.getByRole("button", { name: "Reviews: Harbor Line Electric" }));
  await userEvent.click(
    screen.getByRole("button", { name: "Split with Reviews: Harbor Line Electric" }),
  );
  await guestShown("today-arc");
  if (size === WIDE) {
    await transitionsRunning();
    await scrub("split-create", ramp(240, 8));
  }
  finishAll();
  await page.screenshot({ path: `${OUT}/split-${label(size)}.png` });
  await screen[Symbol.asyncDispose]();
});

it("sidebar hides and shows with the page", async () => {
  const { screen } = await mountShell({ size: WIDE });
  await userEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  await vi.waitFor(() =>
    expect(document.querySelector(".slp-browser-shell")?.getAttribute("data-sidebar")).toBe(
      "hidden",
    ),
  );
  await transitionsRunning();
  await scrub("sidebar-hide", ramp(329, 10));
  finishAll();
  await vi.waitFor(() => expect(document.querySelector(".slp-sidebar")).toBeNull());
  await page.screenshot({ path: `${OUT}/sidebar-hidden-1440x900.png` });
  await userEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
  await transitionsRunning();
  await scrub("sidebar-show", ramp(329, 10));
  finishAll();
  await screen[Symbol.asyncDispose]();
});

it.each([[WIDE], [LAPTOP]] as const)("command bar grows from the address pill %j", async (size) => {
  const { screen } = await mountShell({ size });
  await userEvent.click(screen.getByRole("button", { name: /^Address:/ }));
  await vi.waitFor(() => expect(document.querySelector(".slp-command-bar")).not.toBeNull());
  if (size === WIDE) await scrub("command-grow", ramp(130, 6));
  finishAll();
  const input = document.querySelector<HTMLInputElement>(".slp-command-input-row input")!;
  await userEvent.clear(input);
  await userEvent.type(input, "harbor");
  await vi.waitFor(() =>
    expect(document.querySelectorAll(".slp-command-result").length).toBeGreaterThan(1),
  );
  await page.screenshot({ path: `${OUT}/command-bar-${label(size)}.png` });
  await userEvent.keyboard("{Escape}");
  await screen[Symbol.asyncDispose]();
});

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

const lendRequest: AgentLendRequest = {
  requestId: "request-1" as never,
  itemId: "today-arc" as BrowserItemId,
  mode: "act",
  principal: activity.leases[0]!.principal,
  display: claude,
  reason: "Reply to the three new reviews",
  replacesLeaseId: null,
  requestedAt: "2026-11-17T12:00:02.000Z",
};

const handoff: AgentHandoff = {
  handoffId: "handoff-1" as never,
  itemId: "today-shell" as BrowserItemId,
  tabId: "tab-today-shell",
  display: claude,
  message: "Sign in to Google, then press Done",
  requestedAt: "2026-11-17T12:00:03.000Z",
};

function agentBridge(withRequests: boolean) {
  const noop = () => () => undefined;
  return {
    getAgentActivity: async () => activity,
    listPendingAgentRequests: async () =>
      withRequests
        ? { lendRequests: [lendRequest], handoffs: [handoff] }
        : { lendRequests: [], handoffs: [] },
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
}

function agentSlots(bridge: SlpBrowserBridge): BrowserShellSlots {
  return {
    agentIndicators: ({ activeItemId, titleFor }) => (
      <AgentIndicators activeItemId={activeItemId} titleFor={titleFor} bridge={bridge} />
    ),
    pageOverlay: (itemId) => <PageAgentRing itemId={itemId} bridge={bridge} />,
    tabBadge: (itemId) => <TabAgentBadge itemId={itemId} bridge={bridge} />,
    toolbar: <AgentsPill bridge={bridge} />,
    agentPanel: (
      <AgentPanelView
        width={384}
        threadTitle="Harbor Line quote form"
        threads={[]}
        activeThreadId={null}
        environments={[]}
        environmentId={null}
        top={<RunChecklist />}
        chat={<ThreadSample />}
        footer={null}
        creatingThread={false}
        onSelectThread={() => undefined}
        onNewThread={() => undefined}
        onOpenInT3Window={() => undefined}
        onSelectEnvironment={() => undefined}
        onResizeStart={() => undefined}
        onResizeStep={() => undefined}
      />
    ),
  };
}

it.each([
  ["light", WIDE, false],
  ["light", LAPTOP, false],
  ["dark", WIDE, false],
  ["dark", LAPTOP, false],
  ["light", WIDE, true],
] as const)("agent working %s %j with requests %s", async (theme, size, withRequests) => {
  setTheme(theme);
  const { screen } = await mountShell({
    size,
    panelOpen: true,
    slots: agentSlots(agentBridge(withRequests)),
  });
  await expect.element(screen.getByText("Claude Code on Lewis is working")).toBeVisible();
  if (withRequests)
    await expect.element(screen.getByText("Sign in to Google, then press Done")).toBeVisible();
  seekAll(700);
  await page.screenshot({
    path: `${OUT}/agent-${withRequests ? "requests" : "working"}-${theme}-${label(size)}.png`,
  });
  await screen[Symbol.asyncDispose]();
  setTheme("light");
});

it("agent cursor and ghost preview over the real ring", async () => {
  const cursor = createRef<AgentCursorHandle>();
  const bridge = agentBridge(false);
  const slots = agentSlots(bridge);
  const { screen } = await mountShell({
    size: WIDE,
    panelOpen: true,
    slots: {
      ...slots,
      pageOverlay: (itemId) => (
        <>
          <PageAgentRing itemId={itemId} bridge={bridge} />
          {itemId === ("today-shell" as BrowserItemId) ? (
            <AgentStage
              ghostSelector='[data-fake-guest="tab-today-shell"] .whg-input.is-typing'
              cursorSelector='[data-fake-guest="tab-today-shell"] .whg-field:nth-of-type(2) .whg-input'
              cursorRef={cursor}
            />
          ) : null}
        </>
      ),
    },
  });
  await vi.waitFor(() => expect(document.querySelector(".wh-ghost-target")).not.toBeNull());
  const target = document
    .querySelector('[data-fake-guest="tab-today-shell"] .whg-input.is-typing')!
    .getBoundingClientRect();
  const host = document
    .querySelector(".slp-content-area > .slp-page-overlay")!
    .getBoundingClientRect();
  void cursor.current?.moveTo(target.left - host.left + 36, target.top - host.top + 22);
  await scrub("agent-cursor", ramp(420, 12));
  finishAll();
  void cursor.current?.click();
  await scrub("agent-click", ramp(320, 6));
  seekAll(700);
  await page.screenshot({ path: `${OUT}/agent-cursor-1440x900.png` });
  await screen[Symbol.asyncDispose]();
});
