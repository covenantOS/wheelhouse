import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AgentLeaseId,
  asBrowserTabContextRecord,
  BrowserItemId,
  EnvironmentId,
  PreviewTabId,
  SLP_BROWSER_INVOKE,
  SLP_BROWSER_EVENTS,
  ThreadId,
  type AgentLease,
  type LendTabInput,
  type SlpBrowserBridge,
} from "@t3tools/contracts";
import { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { requestPanelLend } from "./lendAdapter.ts";
import { planPanelLeases } from "./panelLease.ts";
import { readPanelContextRecords, setPanelContextRecords } from "./panelContextRecords.ts";
import { planPanelSend, type PanelTabContext } from "./panelSend.ts";
import { resolveShareThisTab } from "./panelShare.ts";

const environmentId = Schema.decodeSync(EnvironmentId)("env-browser");
const threadId = Schema.decodeSync(ThreadId)("thread-panel-1");
const thread = { environmentId, threadId };
const threadRef = scopeThreadRef(environmentId, threadId);

const tab: PanelTabContext = {
  itemId: Schema.decodeSync(BrowserItemId)("item-docs"),
  tabId: Schema.decodeSync(PreviewTabId)("tab-docs"),
  spaceId: null,
  title: "BrowserView | Electron",
  url: "https://www.electronjs.org/docs/latest/api/browser-view",
  origin: "https://www.electronjs.org",
};

const lease: AgentLease = {
  leaseId: Schema.decodeSync(AgentLeaseId)("lease-1"),
  itemId: tab.itemId,
  tabId: tab.tabId,
  mode: "read",
  state: "active",
  principal: { _tag: "Thread", environmentId, threadId, providerInstanceId: null },
  display: { label: "Panel", providerKind: null, environmentInitial: null },
  grantedAt: "2026-11-16T12:00:00.000Z",
  lastAgentInputAt: null,
  driving: false,
};

afterEach(() => setPanelContextRecords(threadRef, []));

describe("panel contract", () => {
  it("'tell me about this page' yields a browser-tab record on the thread and a read lend", async () => {
    const prompt = "tell me about this page";
    const shareThisTab = resolveShareThisTab({ choice: "auto", prompt });
    const plan = planPanelSend({ text: prompt, shareThisTab, tab, thread });
    setPanelContextRecords(threadRef, plan.record === null ? [] : [plan.record]);

    const records = readPanelContextRecords(threadRef);
    expect(records).toHaveLength(1);
    const record = asBrowserTabContextRecord(records[0]);
    expect(record?.kind).toBe("browser-tab");
    expect(record?.payload).toMatchObject({
      tabId: tab.tabId,
      itemId: tab.itemId,
      mode: "read",
      origin: "https://www.electronjs.org",
      environmentId,
    });

    const lendTab = vi.fn(async (_input: LendTabInput) => lease);
    const bridge = { lendTab, returnTab: vi.fn(async () => {}) } as unknown as SlpBrowserBridge;
    const leasePlan = planPanelLeases({
      held: [],
      want: plan.lend,
      threadActive: false,
      graceElapsed: false,
    });
    expect(leasePlan.lend).not.toBeNull();
    const result = await requestPanelLend(bridge, leasePlan.lend!);

    expect(result._tag).toBe("lent");
    expect(lendTab).toHaveBeenCalledExactlyOnceWith({
      itemId: tab.itemId,
      thread,
      mode: "read",
      fromPanel: true,
    });
  });

  it("clears the record when the share is off", () => {
    const plan = planPanelSend({
      text: "tell me about this page",
      shareThisTab: false,
      tab,
      thread,
    });
    setPanelContextRecords(threadRef, plan.record === null ? [] : [plan.record]);
    expect(readPanelContextRecords(threadRef)).toEqual([]);
  });

  it("only calls bridge methods the contract defines", () => {
    const used = [
      "getSnapshot",
      "updateWindow",
      "focusT3Window",
      "lendTab",
      "returnTab",
      "getAgentContextSettings",
      "setAgentContextSettings",
      "bootstrapAgentProject",
    ];
    for (const method of used) expect(Object.keys(SLP_BROWSER_INVOKE)).toContain(method);
    expect(Object.keys(SLP_BROWSER_EVENTS)).toContain("storeChanged");
  });
});
