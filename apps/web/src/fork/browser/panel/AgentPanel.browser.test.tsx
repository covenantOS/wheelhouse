import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { BrowserWindowId, ServerProvider } from "@t3tools/contracts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../../test/render";
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import { AgentContextSettingsSection } from "./AgentContextSettingsSection.tsx";
import { AgentPanel } from "./AgentPanel.tsx";
import { AgentPanelView } from "./AgentPanelView.tsx";
import { installAskAgentRelay, publishAskAgent } from "./askAgent.ts";
import {
  createFakePanelBridge,
  createFakePanelSnapshot,
  FAKE_ENVIRONMENT_ID,
  FAKE_THREAD_ID,
  FAKE_WINDOW_ID,
} from "./fakePanelBridge.ts";
import { PanelContextChip } from "./PanelContextChip.tsx";
import { readPanelContextRecords } from "./panelContextRecords.ts";

const windowId = FAKE_WINDOW_ID as BrowserWindowId;
const threadRef = scopeThreadRef(FAKE_ENVIRONMENT_ID as EnvironmentId, FAKE_THREAD_ID as ThreadId);

function draftGuard() {
  return {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearDraftThread(threadRef),
  };
}

function FakeChat() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 text-sm">
        <div className="ml-auto max-w-[85%] rounded-2xl bg-muted px-3 py-2">
          tell me about this page
        </div>
        <div className="space-y-2 text-foreground">
          <p className="text-xs text-muted-foreground">Read page: WebContentsView | Electron</p>
          <p>
            This is the Electron API page for WebContentsView, the class that replaced BrowserView.
            It places a WebContents inside a window as a native view.
          </p>
          <p>
            The page covers the constructor options, the webContents property, setBounds and
            getBounds, and the bounds-changed event. Next to it in the sidebar are BaseWindow and
            View, which hold the views you add.
          </p>
        </div>
      </div>
      <div className="p-2">
        <div className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-muted-foreground">
          Ask anything
        </div>
      </div>
    </div>
  );
}

function renderChat() {
  return <FakeChat />;
}

it("captures the panel at 420 and 340 wide with the tab shared", async () => {
  using _draft = draftGuard();
  useComposerDraftStore.getState().setPrompt(threadRef, "tell me about this page");
  for (const width of [420, 340]) {
    const fake = createFakePanelBridge(createFakePanelSnapshot({ panelWidth: width }));
    await page.viewport(width, 720);
    await using screen = await render(
      <div style={{ height: "100vh" }}>
        <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />
      </div>,
    );
    await expect.element(screen.getByText("Share this tab")).toBeVisible();
    await expect.element(screen.getByRole("switch")).toBeChecked();
    await page.screenshot({ path: `../../../../../../.t3/screens/L4/panel-${width}.png` });
  }
});

it("titles the panel Agent and keeps threads and machines in one Threads menu", async () => {
  using _draft = draftGuard();
  await page.viewport(420, 720);
  const onSelectThread = vi.fn();
  const threads = [
    ["thread-3", "Compare Electron view APIs"],
    ["thread-2", "Book the dentist"],
    ["thread-1", "Summarize the Q4 board deck"],
  ].map(([threadId, title], index) => ({
    environmentId: FAKE_ENVIRONMENT_ID as EnvironmentId,
    threadId: threadId as ThreadId,
    title: title!,
    updatedAt: `2026-11-16T1${index}:00:00.000Z`,
  }));
  await using screen = await render(
    <div style={{ height: "100vh" }}>
      <AgentPanelView
        width={420}
        threadTitle="Compare Electron view APIs"
        threads={threads}
        activeThreadId="thread-3"
        environments={[
          { environmentId: FAKE_ENVIRONMENT_ID, label: "DESKTOP-NCPD82S" },
          { environmentId: "env-linux", label: "linux-workstation" },
        ]}
        environmentId={FAKE_ENVIRONMENT_ID}
        chat={<FakeChat />}
        footer={null}
        creatingThread={false}
        onSelectThread={onSelectThread}
        onNewThread={() => undefined}
        onOpenInT3Window={() => undefined}
        onSelectEnvironment={() => undefined}
        onResizeStart={() => undefined}
        onResizeStep={() => undefined}
      />
    </div>,
  );
  await expect.element(screen.getByRole("heading", { name: "Agent" })).toBeVisible();
  await expect.element(screen.getByText("Compare Electron view APIs")).toBeVisible();
  await screen.getByRole("button", { name: "Threads" }).click();
  await expect.element(page.getByRole("menuitemradio", { name: "Book the dentist" })).toBeVisible();
  await expect
    .element(page.getByRole("menuitemradio", { name: "linux-workstation" }))
    .toBeVisible();
  await page.screenshot({
    path: "../../../../../../.t3/screens/ux-reset/u1-panel-threads-menu-420.png",
  });
  await page.getByRole("menuitemradio", { name: "Book the dentist" }).click();
  expect(onSelectThread).toHaveBeenCalledWith(expect.objectContaining({ threadId: "thread-2" }));
});

it("opens to a composer ready to type when the window has no thread", async () => {
  using _draft = draftGuard();
  const fake = createFakePanelBridge(createFakePanelSnapshot({ withThread: false }));
  await page.viewport(340, 480);
  await using screen = await render(
    <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />,
  );
  const composer = screen.getByRole("textbox", { name: "Message the agent" });
  await expect.element(composer).toBeVisible();
  await expect.element(composer).toHaveFocus();
  await expect.element(screen.getByText("No thread in this window.")).not.toBeInTheDocument();
});

it("lends the tab in read mode and publishes the record while the draft points at the page", async () => {
  using _draft = draftGuard();
  const fake = createFakePanelBridge();
  await page.viewport(420, 720);
  await using screen = await render(
    <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />,
  );
  await expect.element(screen.getByRole("switch")).not.toBeChecked();
  expect(fake.lendTab).not.toHaveBeenCalled();

  await act(async () =>
    useComposerDraftStore.getState().setPrompt(threadRef, "tell me about this page"),
  );

  await expect.element(screen.getByRole("switch")).toBeChecked();
  await vi.waitFor(() =>
    expect(fake.lendTab).toHaveBeenCalledExactlyOnceWith({
      itemId: "item-docs",
      thread: { environmentId: FAKE_ENVIRONMENT_ID, threadId: FAKE_THREAD_ID },
      mode: "read",
      fromPanel: true,
    }),
  );
  const [record] = readPanelContextRecords(threadRef);
  expect(record?.kind).toBe("browser-tab");
  expect(record?.payload.tabId).toBe("tab-docs");
});

it("lends in act mode when the message asks for something done on the page", async () => {
  using _draft = draftGuard();
  const fake = createFakePanelBridge();
  await page.viewport(420, 720);
  await using _screen = await render(
    <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />,
  );
  await act(async () =>
    useComposerDraftStore.getState().setPrompt(threadRef, "click the sidebar link on this page"),
  );
  await vi.waitFor(() =>
    expect(fake.lendTab).toHaveBeenCalledWith(expect.objectContaining({ mode: "act" })),
  );
  expect(readPanelContextRecords(threadRef)[0]?.payload.mode).toBe("act");
});

it("keeps the tab private when the toggle is off, whatever the message says", async () => {
  using _draft = draftGuard();
  const fake = createFakePanelBridge();
  await page.viewport(420, 720);
  await using screen = await render(
    <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />,
  );
  await act(async () => useComposerDraftStore.getState().setPrompt(threadRef, "look at this"));
  await expect.element(screen.getByRole("switch")).toBeChecked();
  await screen.getByRole("switch").click();
  await expect.element(screen.getByRole("switch")).not.toBeChecked();
  expect(readPanelContextRecords(threadRef)).toEqual([]);
  expect(fake.returnTab).toHaveBeenCalled();
});

it("resizes from the keyboard and saves the width through the bridge", async () => {
  using _draft = draftGuard();
  const fake = createFakePanelBridge();
  await page.viewport(900, 600);
  await using screen = await render(
    <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />,
  );
  const handle = screen.getByRole("separator", { name: "Resize agent panel" });
  (handle.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowLeft}");
  await vi.waitFor(() =>
    expect(fake.updateWindow).toHaveBeenCalledWith({ windowId: FAKE_WINDOW_ID, panelWidth: 436 }),
  );
  await expect.element(handle).toHaveAttribute("aria-valuenow", "436");
  for (let press = 0; press < 40; press += 1) await userEvent.keyboard("{ArrowRight}");
  await vi.waitFor(() =>
    expect(fake.updateWindow).toHaveBeenLastCalledWith({
      windowId: FAKE_WINDOW_ID,
      panelWidth: 340,
    }),
  );
});

it("resizes by dragging the edge", async () => {
  using _draft = draftGuard();
  const fake = createFakePanelBridge();
  await page.viewport(900, 600);
  await using screen = await render(
    <div style={{ display: "flex", height: "100vh" }}>
      <div data-testid="page" style={{ flex: 1 }} />
      <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />
    </div>,
  );
  const handle = screen.getByRole("separator", { name: "Resize agent panel" });
  await userEvent.dragAndDrop(handle, screen.getByTestId("page"));
  await vi.waitFor(() => expect(fake.updateWindow).toHaveBeenCalled());
  const saved = fake.updateWindow.mock.calls.at(-1)?.[0]?.panelWidth;
  expect(saved).toBeGreaterThan(420);
  expect(saved).toBeLessThanOrEqual(960);
});

it("puts an Ask agent request from the command bar into the composer", async () => {
  using _draft = draftGuard();
  installAskAgentRelay();
  const fake = createFakePanelBridge();
  await page.viewport(420, 720);
  await using _screen = await render(
    <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />,
  );
  await act(async () => publishAskAgent({ windowId, text: "find me a flight to Austin" }));
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "find me a flight to Austin",
    ),
  );
});

it("holds an Ask agent that arrives before the panel is open", async () => {
  using _draft = draftGuard();
  installAskAgentRelay();
  window.dispatchEvent(
    new CustomEvent("slp-browser:ask-agent", {
      detail: { windowId, sourceItemId: null, text: "summarize this tab" },
    }),
  );
  const fake = createFakePanelBridge();
  await page.viewport(420, 720);
  await using _screen = await render(
    <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />,
  );
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "summarize this tab",
    ),
  );
});

it("opens the T3 window from the header", async () => {
  using _draft = draftGuard();
  const fake = createFakePanelBridge();
  await page.viewport(420, 720);
  await using screen = await render(
    <AgentPanel windowId={windowId} bridge={fake.bridge} renderChat={renderChat} />,
  );
  await screen.getByRole("button", { name: "Open in T3 window" }).click();
  expect(fake.focusT3Window).toHaveBeenCalledOnce();
});

it("hides the chip when the window shows no live tab", async () => {
  using _draft = draftGuard();
  const chip = await render(
    <PanelContextChip
      tab={null}
      faviconUrl={null}
      shareThisTab={false}
      mode="none"
      onShareChange={() => undefined}
    />,
  );
  expect(chip.container.querySelector("[data-slp-panel-context-chip]")).toBeNull();
  await chip[Symbol.asyncDispose]();
});

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("claude"),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-16T00:00:00.000Z",
    models: [
      { slug: "claude-sonnet-5-5", name: "Sonnet 5.5", isCustom: false, capabilities: {} },
      { slug: "claude-opus-5-5", name: "Opus 5.5", isCustom: false, capabilities: {} },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-16T00:00:00.000Z",
    models: [{ slug: "gpt-6.1-sol", name: "GPT-6.1 Sol", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  },
];

it("saves the vault path and Keystone URL, writes the project files and captures the section", async () => {
  using _draft = draftGuard();
  const fake = createFakePanelBridge();
  await page.viewport(720, 640);
  await using screen = await render(
    <div className="mx-auto max-w-xl p-4">
      <AgentContextSettingsSection bridge={fake.bridge} providers={providers} />
    </div>,
  );
  const vault = screen.getByRole("textbox", { name: "Vault folder" });
  await expect.element(vault).toBeEnabled();
  await userEvent.fill(vault, "C:\\Users\\demo\\Obsidian");
  await userEvent.tab();
  await vi.waitFor(() =>
    expect(fake.setAgentContextSettings).toHaveBeenLastCalledWith({
      vaultPath: "C:\\Users\\demo\\Obsidian",
      keystoneMcpUrl: null,
      defaultPanelProvider: null,
      defaultPanelModel: null,
    }),
  );

  const keystone = screen.getByRole("textbox", { name: "Keystone MCP URL" });
  await userEvent.fill(keystone, "https://mcp.keystonecloud.ai/mcp");
  await userEvent.tab();
  await vi.waitFor(() =>
    expect(fake.settings().keystoneMcpUrl).toBe("https://mcp.keystonecloud.ai/mcp"),
  );
  await expect
    .element(screen.getByText(/Agents start in C:\\Users\\demo\\Wheelhouse\\agent/))
    .toBeVisible();
  expect(fake.bootstrapAgentProject).toHaveBeenCalled();

  await screen.getByRole("combobox", { name: "Default panel provider" }).click();
  await page.getByRole("option", { name: "Claude" }).click();
  await vi.waitFor(() => expect(fake.settings().defaultPanelProvider).toBe("claude"));
  await screen.getByRole("combobox", { name: "Default panel model" }).click();
  await page.getByRole("option", { name: "Sonnet 5.5" }).click();
  await vi.waitFor(() => expect(fake.settings().defaultPanelModel).toBe("claude-sonnet-5-5"));
  await page.screenshot({ path: "../../../../../../.t3/screens/L4/settings-agent-context.png" });
});

it("refuses a Keystone URL that carries a token and saves nothing", async () => {
  using _draft = draftGuard();
  const fake = createFakePanelBridge();
  await page.viewport(720, 520);
  await using screen = await render(
    <div className="mx-auto max-w-xl p-4">
      <AgentContextSettingsSection bridge={fake.bridge} providers={providers} />
    </div>,
  );
  const keystone = screen.getByRole("textbox", { name: "Keystone MCP URL" });
  await expect.element(keystone).toBeEnabled();
  await userEvent.fill(keystone, "https://mcp.keystonecloud.ai/mcp?token=abc");
  await userEvent.tab();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Remove the token from the URL.");
  await expect.element(keystone).toHaveValue("https://mcp.keystonecloud.ai/mcp?token=abc");
  expect(fake.setAgentContextSettings).not.toHaveBeenCalled();
  await page.screenshot({
    path: "../../../../../../.t3/screens/L4/settings-agent-context-error.png",
  });
});
