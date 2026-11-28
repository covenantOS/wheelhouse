import {
  AgentLeaseId,
  asBrowserTabContextRecord,
  BrowserItemId,
  EnvironmentId,
  PreviewTabId,
  ThreadId,
  type AgentLease,
  type LendTabInput,
  type SlpBrowserBridge,
} from "@t3tools/contracts";
import { Schema } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { requestPanelLend, returnPanelLend } from "./lendAdapter.ts";
import {
  makePanelTabRecord,
  panelRequestsActionOnPage,
  panelShareTriggered,
  planPanelSend,
  type PanelTabContext,
} from "./panelSend.ts";

const decodeAgentLeaseId = Schema.decodeSync(AgentLeaseId);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeThreadId = Schema.decodeSync(ThreadId);
const decodeBrowserItemId = Schema.decodeSync(BrowserItemId);
const decodePreviewTabId = Schema.decodeSync(PreviewTabId);

const environmentId = decodeEnvironmentId("env-browser");
const threadId = decodeThreadId("thread-panel-1");
const thread = { environmentId, threadId };

const activeTab: PanelTabContext = {
  itemId: decodeBrowserItemId("item-active"),
  tabId: decodePreviewTabId("tab-active"),
  spaceId: null,
  title: "Inbox",
  url: "https://mail.google.com/mail/u/0/#inbox",
  origin: "https://mail.google.com",
};

const lease: AgentLease = {
  leaseId: decodeAgentLeaseId("lease-1"),
  itemId: activeTab.itemId,
  tabId: activeTab.tabId,
  mode: "read",
  state: "active",
  principal: { _tag: "Thread", environmentId, threadId, providerInstanceId: null },
  display: { label: "Panel", providerKind: null, environmentInitial: null },
  grantedAt: "2026-11-16T12:00:00.000Z",
  lastAgentInputAt: null,
  driving: false,
};

function fakeBridge(): {
  readonly bridge: SlpBrowserBridge;
  readonly lendTab: ReturnType<typeof vi.fn<(input: LendTabInput) => Promise<AgentLease>>>;
} {
  const lendTab = vi.fn(async () => lease);
  const bridge = {
    lendTab,
    returnTab: vi.fn(async () => {}),
  } as unknown as SlpBrowserBridge;
  return { bridge, lendTab };
}

describe("panel send", () => {
  it("turns the share on for a message that points at the page", () => {
    expect(panelShareTriggered("tell me about this page")).toBe(true);
    expect(panelShareTriggered("summarize what is here")).toBe(true);
    expect(panelShareTriggered("write me a haiku about frogs")).toBe(false);
  });

  it("asks for an action only when the message wants one done on the page", () => {
    expect(panelRequestsActionOnPage("click the signup button on this page")).toBe(true);
    expect(panelRequestsActionOnPage("fill in the password field here")).toBe(true);
    expect(panelRequestsActionOnPage("tell me about this page")).toBe(false);
  });

  it("produces a browser-tab record and a read lend for the active tab", async () => {
    const plan = planPanelSend({
      text: "tell me about this page",
      shareThisTab: true,
      tab: activeTab,
      thread,
    });

    expect(plan.mode).toBe("read");
    expect(plan.record).not.toBeNull();
    expect(plan.lend).toEqual({
      itemId: activeTab.itemId,
      thread,
      mode: "read",
      fromPanel: true,
    });

    const record = asBrowserTabContextRecord(plan.record);
    expect(record?.kind).toBe("browser-tab");
    expect(record?.payload.tabId).toBe(activeTab.tabId);
    expect(record?.payload.itemId).toBe(activeTab.itemId);
    expect(record?.payload.title).toBe("Inbox");
    expect(record?.payload.origin).toBe("https://mail.google.com");
    expect(record?.payload.mode).toBe("read");
    expect(record?.payload.environmentId).toBe(environmentId);

    const { bridge, lendTab } = fakeBridge();
    const result = await requestPanelLend(bridge, plan.lend!);

    expect(result).toEqual({ _tag: "lent", lease });
    expect(lendTab).toHaveBeenCalledWith({
      itemId: activeTab.itemId,
      thread,
      mode: "read",
      fromPanel: true,
    });
  });

  it("lends in act mode when the message asks for something done on the page", () => {
    const plan = planPanelSend({
      text: "click the sign in button on this page",
      shareThisTab: true,
      tab: activeTab,
      thread,
    });

    expect(plan.mode).toBe("act");
    expect(plan.lend?.mode).toBe("act");
    expect(plan.record?.payload.mode).toBe("act");
  });

  it("shares nothing when the toggle is off", () => {
    const plan = planPanelSend({
      text: "tell me about this page",
      shareThisTab: false,
      tab: activeTab,
      thread,
    });

    expect(plan).toEqual({ mode: "none", record: null, lend: null });
  });

  it("shares nothing when the window shows no tab", () => {
    const plan = planPanelSend({
      text: "tell me about this page",
      shareThisTab: true,
      tab: null,
      thread,
    });

    expect(plan).toEqual({ mode: "none", record: null, lend: null });
  });

  it("keeps one record per tab, so the chip does not stack up", () => {
    const first = makePanelTabRecord({ tab: activeTab, thread, mode: "read" });
    const second = makePanelTabRecord({ tab: activeTab, thread, mode: "act" });

    expect(first.contextId).toBe(second.contextId);
  });

  it("reports a missing bridge instead of throwing", async () => {
    const result = await requestPanelLend(undefined, {
      itemId: activeTab.itemId,
      thread,
      mode: "read",
    });

    expect(result._tag).toBe("unavailable");
  });

  it("gives the tab back", async () => {
    const { bridge } = fakeBridge();
    const result = await returnPanelLend(bridge, lease.leaseId);

    expect(result).toEqual({ _tag: "returned" });
  });
});
