import { describe, expect, it } from "@effect/vitest";

import type {
  AgentActivitySnapshot,
  BrowserItemId,
  BrowserStoreSnapshot,
  BrowserWindowId,
  SpaceId,
} from "@t3tools/contracts";

import { dotBitmap } from "./AgentTray.ts";
import { makeBindingLedger } from "./bindings.ts";
import {
  AGENT_ECHO_WINDOW_MS,
  isHumanKeyPress,
  isHumanMousePress,
  isStopAllChord,
} from "./humanInput.ts";
import { buildInventory, withLocalDriving } from "./inventory.ts";

const space = "space-work" as SpaceId;
const windowId = "window-1" as BrowserWindowId;
const item = (id: string, overrides: Record<string, unknown> = {}) => ({
  id: id as BrowserItemId,
  kind: "today" as const,
  spaceId: space,
  profileId: null,
  liveFolder: null,
  parentId: null,
  position: 1,
  url: `https://${id}.example.com/path?q=1`,
  title: id,
  customTitle: null,
  faviconUrl: null,
  pinnedUrl: null,
  keepAwake: false,
  collapsed: false,
  openerItemId: null,
  createdAt: "2026-11-16T00:00:00.000Z",
  lastShownAt: null,
  archivedAt: null,
  ...overrides,
});

const snapshot: BrowserStoreSnapshot = {
  revision: 3,
  spaces: [
    {
      id: space,
      name: "Work",
      icon: null,
      color: null,
      profileId: "profile-work",
      position: 1,
      archiveAfterMs: 43_200_000,
      searchEngine: "google",
      createdAt: "2026-11-16T00:00:00.000Z",
    },
  ],
  items: [
    item("mail", { customTitle: "My mail" }),
    item("folder", { kind: "folder", url: null }),
    item("star", { kind: "favorite", spaceId: null }),
    item("asleep"),
  ],
  splits: [],
  windows: [
    {
      id: windowId,
      kind: "browser",
      bounds: null,
      maximized: false,
      activeSpaceId: space,
      activeItemId: "mail" as BrowserItemId,
      sidebarWidth: 240,
      sidebarCollapsed: false,
      panelOpen: false,
      panelWidth: 420,
      panelThread: null,
    },
  ],
  live: [
    {
      itemId: "mail" as BrowserItemId,
      tabId: "tab-mail",
      windowId,
      loading: false,
      audible: false,
      muted: false,
      canGoBack: false,
      canGoForward: false,
    },
    {
      itemId: "star" as BrowserItemId,
      tabId: "tab-star",
      windowId,
      loading: false,
      audible: false,
      muted: false,
      canGoBack: false,
      canGoForward: false,
    },
  ],
};

describe("buildInventory", () => {
  it("lists tabs with their space's profile, live tab ids and the focused tab", () => {
    const inventory = buildInventory({
      revision: 9,
      snapshot,
      profiles: [{ id: "default", name: "Default", kind: "persistent" }],
      settings: { localLendApproval: "auto", outsideLendApproval: "prompt-once-per-client" },
      focusedWindowId: windowId,
      agentInputAt: (tabId) => (tabId === "tab-mail" ? Date.UTC(2026, 10, 16) : null),
    });
    expect(inventory.items.map((entry) => entry.itemId)).toEqual(["mail", "star", "asleep"]);
    expect(inventory.items[0]).toMatchObject({
      title: "My mail",
      profileId: "profile-work",
      tabId: "tab-mail",
      shown: true,
      lastAgentInputAt: "2026-11-16T00:00:00.000Z",
    });
    expect(inventory.items[1]).toMatchObject({ kind: "favorite", profileId: "profile-work" });
    expect(inventory.items[2]).toMatchObject({ tabId: null, shown: false });
    expect(inventory.current).toEqual({ windowId, itemId: "mail" });
    expect(inventory.spaces).toEqual([
      { id: space, name: "Work", profileId: "profile-work", shownInWindow: true },
    ]);
  });
});

describe("withLocalDriving", () => {
  it("drives the ring from this machine's agent input, not the server's guess", () => {
    const activity = {
      leases: [{ tabId: "tab-mail", driving: false, lastAgentInputAt: null }],
      backgroundTabs: [{ tabId: "tab-bg", driving: true }],
    } as unknown as AgentActivitySnapshot;
    const now = 1_000_000;
    const merged = withLocalDriving(
      activity,
      (tabId) => (tabId === "tab-mail" ? now - 1_000 : tabId === "tab-bg" ? now - 60_000 : null),
      now,
    );
    expect(merged.leases[0]?.driving).toBe(true);
    expect(merged.backgroundTabs[0]?.driving).toBe(false);
  });

  it("keeps the tabs whose Stop the server has not proven yet", () => {
    const stopping = [
      {
        threadId: "thread-1",
        tabId: "tab-mail",
        display: { label: "Claude Code on Lewis", providerKind: null, environmentInitial: "L" },
        reason: "running-action",
        since: "2026-11-16T12:00:00.000Z",
      },
    ];
    const activity = {
      leases: [],
      backgroundTabs: [],
      stopping,
    } as unknown as AgentActivitySnapshot;
    expect(withLocalDriving(activity, () => null, 0).stopping).toEqual(stopping);
  });
});

describe("human input on a lent tab", () => {
  it("counts a press as the user's unless it echoes the agent's click", () => {
    const now = 10_000;
    const agentClick = [{ x: 100, y: 200, at: now - 50 }];
    expect(isHumanMousePress({ type: "mouseDown", x: 101, y: 199 }, agentClick, now)).toBe(false);
    expect(isHumanMousePress({ type: "mouseDown", x: 300, y: 200 }, agentClick, now)).toBe(true);
    expect(
      isHumanMousePress(
        { type: "mouseDown", x: 100, y: 200 },
        agentClick,
        now + AGENT_ECHO_WINDOW_MS,
      ),
    ).toBe(true);
    expect(isHumanMousePress({ type: "mouseMove", x: 300, y: 200 }, agentClick, now)).toBe(false);
  });

  it("counts typing as the user's only while the agent is not driving", () => {
    expect(isHumanKeyPress({ type: "keyDown", key: "a" }, false)).toBe(true);
    expect(isHumanKeyPress({ type: "keyDown", key: "a" }, true)).toBe(false);
    expect(isHumanKeyPress({ type: "keyDown", key: "Shift" }, false)).toBe(false);
    expect(isHumanKeyPress({ type: "keyDown", key: "a", isAutoRepeat: true }, false)).toBe(false);
  });

  it("matches Ctrl+Shift+Backspace, and Cmd on macOS", () => {
    const chord = { type: "keyDown", key: "Backspace", shift: true, control: true };
    expect(isStopAllChord(chord, "win32")).toBe(true);
    expect(isStopAllChord({ ...chord, alt: true }, "win32")).toBe(false);
    expect(isStopAllChord({ ...chord, control: false, meta: true }, "win32")).toBe(false);
    expect(isStopAllChord({ ...chord, control: false, meta: true }, "darwin")).toBe(true);
    expect(isStopAllChord({ ...chord, type: "keyUp" }, "win32")).toBe(false);
  });
});

describe("dotBitmap", () => {
  it("draws an opaque center and transparent corners", () => {
    const size = 16;
    const bitmap = dotBitmap(size, { r: 255, g: 0, b: 0 });
    const alphaAt = (x: number, y: number) => bitmap[(y * size + x) * 4 + 3];
    expect(bitmap.length).toBe(size * size * 4);
    expect(alphaAt(8, 8)).toBe(255);
    expect(alphaAt(0, 0)).toBe(0);
    expect(bitmap[(8 * size + 8) * 4 + 2]).toBe(255);
  });
});

describe("binding ledger", () => {
  const tabId = "will-tab-1";
  const serverTab = (threadId: string) => ({ threadId: threadId as never, tabId });
  it("a release from an earlier lend leaves the newer binding in place", () => {
    const ledger = makeBindingLedger();
    const first = { bindId: "bind-a", tabId, serverTab: serverTab("thread-a") };
    const second = { bindId: "bind-b", tabId, serverTab: serverTab("thread-b") };
    ledger.record(first, true);
    ledger.record(second, true);
    expect(
      ledger.shouldApply({ bindId: "x", tabId, serverTab: null, releasesBindId: "bind-a" }),
    ).toBe(false);
    expect(
      ledger.shouldApply({ bindId: "y", tabId, serverTab: null, releasesBindId: "bind-b" }),
    ).toBe(true);
    expect(ledger.shouldApply({ bindId: "z", tabId, serverTab: null })).toBe(true);
  });

  it("a bind that failed or a local stop leaves nothing for a release to match", () => {
    const ledger = makeBindingLedger();
    ledger.record({ bindId: "bind-a", tabId, serverTab: serverTab("thread-a") }, false);
    expect(
      ledger.shouldApply({ bindId: "x", tabId, serverTab: null, releasesBindId: "bind-a" }),
    ).toBe(false);
    ledger.record({ bindId: "bind-b", tabId, serverTab: serverTab("thread-b") }, true);
    ledger.clear(tabId);
    expect(
      ledger.shouldApply({ bindId: "y", tabId, serverTab: null, releasesBindId: "bind-b" }),
    ).toBe(false);
  });
});
