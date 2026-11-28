import type {
  AgentActivitySnapshot,
  AgentHandoff,
  AgentLendRequest,
  BrowserItemId,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../../test/render";
import "~/index.css";
import { AgentIndicators, PageAgentRing } from "./AgentIndicators";
import { AgentsPill } from "./AgentsPill";
import { TabAgentBadge } from "./TabAgentBadge";

const lewis = { label: "Claude Code on Lewis", providerKind: null, environmentInitial: "L" };
const local = { label: "Fix the inbox", providerKind: "codex", environmentInitial: null };

const activity: AgentActivitySnapshot = {
  leases: [
    {
      leaseId: "lease-mail" as never,
      itemId: "item-mail" as BrowserItemId,
      tabId: "tab-mail",
      mode: "act",
      state: "active",
      principal: {
        _tag: "OutsideClient",
        clientId: "client-1",
        clientName: "Claude Code",
        machine: "Lewis",
        mirrorThreadId: "mirror-1" as never,
      },
      display: lewis,
      grantedAt: "2026-11-16T12:00:00.000Z",
      lastAgentInputAt: "2026-11-16T12:00:01.000Z",
      driving: true,
    },
    {
      leaseId: "lease-docs" as never,
      itemId: "item-docs" as BrowserItemId,
      tabId: "tab-docs",
      mode: "read",
      state: "active",
      principal: {
        _tag: "Thread",
        environmentId: "env" as never,
        threadId: "thread-1" as never,
        providerInstanceId: null,
      },
      display: local,
      grantedAt: "2026-11-16T12:00:00.000Z",
      lastAgentInputAt: null,
      driving: false,
    },
  ],
  backgroundTabs: [
    {
      tabId: "tab-bg",
      threadId: "thread-2" as never,
      spaceId: null,
      profileId: "default",
      title: "Stripe dashboard",
      origin: "https://dashboard.stripe.com",
      display: { label: "Codex: invoices", providerKind: "codex", environmentInitial: null },
      driving: false,
    },
  ],
};

const lendRequest: AgentLendRequest = {
  requestId: "request-1" as never,
  itemId: "item-calendar" as BrowserItemId,
  mode: "act",
  principal: activity.leases[0]!.principal,
  display: lewis,
  reason: "Book the Thursday slot you asked for",
  replacesLeaseId: null,
  requestedAt: "2026-11-16T12:00:02.000Z",
};

const handoff: AgentHandoff = {
  handoffId: "handoff-1" as never,
  itemId: "item-mail" as BrowserItemId,
  tabId: "tab-mail",
  display: lewis,
  message: "Sign in to Google, then press Done",
  requestedAt: "2026-11-16T12:00:03.000Z",
};

const fakeBridge = (snapshot: AgentActivitySnapshot = activity) => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const on = (name: string) => (listener: (payload: unknown) => void) => {
    const set = listeners.get(name) ?? new Set();
    set.add(listener);
    listeners.set(name, set);
    return () => set.delete(listener);
  };
  const emit = (name: string, payload: unknown) => {
    for (const listener of listeners.get(name) ?? []) listener(payload);
  };
  const bridge = {
    getAgentActivity: async () => snapshot,
    listPendingAgentRequests: async () => ({ lendRequests: [], handoffs: [] }),
    stopAgent: async () => undefined,
    onAgentActivityChanged: on("agentActivityChanged"),
    onLendRequest: on("lendRequest"),
    onLendRequestSettled: on("lendRequestSettled"),
    onHandoff: on("handoff"),
    onHandoffSettled: on("handoffSettled"),
    stopLease: async () => undefined,
    stopAllAgents: async () => undefined,
    takeOver: async () => undefined,
    handBack: async () => undefined,
    respondToLendRequest: async () => undefined,
    resolveHandoff: async () => undefined,
  } as unknown as SlpBrowserBridge;
  return { bridge, emit };
};

function Frame(props: { readonly bridge: SlpBrowserBridge }) {
  return (
    <div className="flex h-screen w-screen bg-background text-foreground">
      <aside className="flex w-60 flex-col gap-1 border-r p-3 text-sm">
        {[
          ["item-mail", "Inbox"],
          ["item-docs", "Design doc"],
          ["item-calendar", "Calendar"],
        ].map(([id, title]) => (
          <div key={id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent">
            <span className="size-4 rounded-sm bg-muted" />
            <span className="flex-1 truncate">{title}</span>
            <TabAgentBadge itemId={id as BrowserItemId} bridge={props.bridge} />
          </div>
        ))}
      </aside>
      <main className="flex flex-1 flex-col">
        <div className="flex items-center justify-end gap-2 border-b p-2">
          <AgentsPill bridge={props.bridge} />
        </div>
        <div className="relative m-2 flex-1 overflow-hidden rounded-lg border bg-muted/40">
          <div className="p-8 text-muted-foreground">Inbox: 3 unread</div>
          <PageAgentRing itemId={"item-mail" as BrowserItemId} bridge={props.bridge} />
          <div className="absolute top-2 right-2 z-50">
            <AgentIndicators
              activeItemId={"item-mail" as BrowserItemId}
              titleFor={(itemId) => (itemId === "item-calendar" ? "Calendar" : "Inbox")}
              bridge={props.bridge}
            />
          </div>
        </div>
      </main>
    </div>
  );
}

it("captures the page ring, chip, prompts and the Agents pill", async () => {
  const fake = fakeBridge();
  await page.viewport(1280, 800);
  await using screen = await render(<Frame bridge={fake.bridge} />, { router: false });
  await expect.element(screen.getByText("Claude Code on Lewis is working")).toBeVisible();
  await act(async () => {
    fake.emit("lendRequest", lendRequest);
    fake.emit("handoff", handoff);
  });
  await expect.element(screen.getByText(/Sign in to Google, then press Done/)).toBeVisible();
  await page.screenshot({ path: "../../../../../../.t3/screens/L3/indicators-1280x800.png" });

  await userEvent.click(screen.getByRole("button", { name: "Agents: 3" }));
  await expect.element(screen.getByRole("button", { name: "Stop all" })).toBeVisible();
  await vi.waitFor(() => {
    const popup = document.querySelector('[data-slot="popover-popup"]');
    expect(popup === null ? null : getComputedStyle(popup).opacity).toBe("1");
  });
  await page.screenshot({ path: "../../../../../../.t3/screens/L3/agents-pill-1280x800.png" });

  await page.viewport(800, 600);
  await page.screenshot({ path: "../../../../../../.t3/screens/L3/agents-pill-800x600.png" });
});

it("keeps the Agents warning and Stop control visible when audit logging fails", async () => {
  const fake = fakeBridge({
    leases: [],
    backgroundTabs: [],
    audit: { healthy: false, failedAt: "2026-11-16T12:00:00.000Z" },
  });
  await using screen = await render(<AgentsPill bridge={fake.bridge} />, { router: false });
  await userEvent.click(screen.getByRole("button", { name: "Agents: audit unavailable" }));
  await expect
    .element(screen.getByText(/Agent actions are paused because audit logging is unavailable/))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Stop all" })).toBeVisible();
});
