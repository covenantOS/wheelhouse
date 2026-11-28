import {
  BrowserStoreSnapshot,
  DEFAULT_AGENT_CONTEXT_SETTINGS,
  SLP_BROWSER_CONTRACT_VERSION,
  type AgentContextSettings,
  type AgentLease,
  type BrowserWindowId,
  type BrowserWindowState,
  type LendTabInput,
  type SlpBrowserBridge,
  type UpdateWindowInput,
} from "@t3tools/contracts";
import { Schema } from "effect";
import { vi } from "vite-plus/test";

type MutableSnapshot = {
  -readonly [K in keyof BrowserStoreSnapshot]: BrowserStoreSnapshot[K];
};

const decodeSnapshot = Schema.decodeUnknownSync(BrowserStoreSnapshot);

export const FAKE_WINDOW_ID = "window-main";
export const FAKE_ENVIRONMENT_ID = "env-browser";
export const FAKE_THREAD_ID = "thread-panel-1";
const FAKE_ITEM_ID = "item-docs";
const FAKE_TAB_ID = "tab-docs";

function iconFor(letter: string, color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/><text x="16" y="22" text-anchor="middle" font-family="Arial" font-size="17" font-weight="700" fill="white">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function createFakePanelSnapshot(
  overrides: { readonly panelWidth?: number; readonly withThread?: boolean } = {},
): BrowserStoreSnapshot {
  return decodeSnapshot({
    revision: 1,
    spaces: [
      {
        id: "space-work",
        name: "Work",
        icon: null,
        color: "#4f7cff",
        profileId: "default",
        position: 1,
        archiveAfterMs: 43_200_000,
        searchEngine: "google",
        createdAt: "2026-11-16T08:00:00.000Z",
      },
    ],
    items: [
      {
        id: FAKE_ITEM_ID,
        kind: "today",
        spaceId: "space-work",
        profileId: null,
        liveFolder: null,
        parentId: null,
        position: 1,
        url: "https://www.electronjs.org/docs/latest/api/web-contents-view",
        title: "WebContentsView | Electron",
        customTitle: null,
        faviconUrl: iconFor("E", "#2f3241"),
        pinnedUrl: null,
        keepAwake: false,
        collapsed: false,
        openerItemId: null,
        createdAt: "2026-11-16T09:00:00.000Z",
        lastShownAt: "2026-11-16T09:30:00.000Z",
        archivedAt: null,
      },
    ],
    splits: [],
    windows: [
      {
        id: FAKE_WINDOW_ID,
        kind: "browser",
        bounds: null,
        maximized: false,
        activeSpaceId: "space-work",
        activeItemId: FAKE_ITEM_ID,
        sidebarWidth: 260,
        sidebarCollapsed: false,
        panelOpen: true,
        panelWidth: overrides.panelWidth ?? 420,
        panelThread:
          overrides.withThread === false
            ? null
            : { environmentId: FAKE_ENVIRONMENT_ID, threadId: FAKE_THREAD_ID },
      },
    ],
    live: [
      {
        itemId: FAKE_ITEM_ID,
        tabId: FAKE_TAB_ID,
        windowId: FAKE_WINDOW_ID,
        loading: false,
        audible: false,
        muted: false,
        canGoBack: true,
        canGoForward: false,
      },
    ],
  });
}

export interface FakePanelBridge {
  readonly bridge: SlpBrowserBridge;
  readonly updateWindow: ReturnType<typeof vi.fn<(input: UpdateWindowInput) => Promise<unknown>>>;
  readonly lendTab: ReturnType<typeof vi.fn<(input: LendTabInput) => Promise<AgentLease>>>;
  readonly returnTab: ReturnType<typeof vi.fn<(input: { leaseId: string }) => Promise<void>>>;
  readonly focusT3Window: ReturnType<typeof vi.fn<() => Promise<void>>>;
  readonly setAgentContextSettings: ReturnType<
    typeof vi.fn<(input: AgentContextSettings) => Promise<AgentContextSettings>>
  >;
  readonly bootstrapAgentProject: ReturnType<typeof vi.fn<() => Promise<unknown>>>;
  readonly settings: () => AgentContextSettings;
  readonly emitStoreChanged: () => void;
}

export function createFakePanelBridge(
  initial: BrowserStoreSnapshot = createFakePanelSnapshot(),
  initialSettings: AgentContextSettings = DEFAULT_AGENT_CONTEXT_SETTINGS,
): FakePanelBridge {
  let snapshot: MutableSnapshot = { ...initial };
  let settings = initialSettings;
  const storeListeners = new Set<(event: unknown) => void>();
  const emitStoreChanged = () => {
    for (const listener of storeListeners) listener({ revision: snapshot.revision, changes: [] });
  };

  const updateWindow = vi.fn(async (input: UpdateWindowInput) => {
    const { windowId, ...patch } = input;
    snapshot = {
      ...snapshot,
      revision: snapshot.revision + 1,
      windows: snapshot.windows.map((window) =>
        window.id === (windowId as BrowserWindowId)
          ? ({ ...window, ...patch } as BrowserWindowState)
          : window,
      ),
    };
    emitStoreChanged();
    return snapshot.windows.find((window) => window.id === windowId);
  });
  const lendTab = vi.fn(async (input: LendTabInput): Promise<AgentLease> => {
    return {
      leaseId: "lease-fake-1",
      itemId: input.itemId,
      tabId: FAKE_TAB_ID,
      mode: input.mode,
      state: "active",
      principal: { _tag: "Thread", ...input.thread, providerInstanceId: null },
      display: { label: "Panel", providerKind: null, environmentInitial: null },
      grantedAt: "2026-11-16T12:00:00.000Z",
      lastAgentInputAt: null,
      driving: false,
    } as unknown as AgentLease;
  });
  const returnTab = vi.fn(async (_input: { leaseId: string }) => {});
  const focusT3Window = vi.fn(async () => {});
  const setAgentContextSettings = vi.fn(async (input: AgentContextSettings) => {
    settings = input;
    return input;
  });
  const bootstrapAgentProject = vi.fn(async () => ({
    projectRoot: "C:\\Users\\demo\\Wheelhouse\\agent",
    writtenFiles: ["AGENTS.md", "CLAUDE.md", ".mcp.json", ".claude/settings.json"],
  }));

  const bridge = {
    contractVersion: SLP_BROWSER_CONTRACT_VERSION,
    getSnapshot: vi.fn(async () => snapshot),
    onStoreChanged: (listener: (event: unknown) => void) => {
      storeListeners.add(listener);
      return () => {
        storeListeners.delete(listener);
      };
    },
    onShellCommand: () => () => {},
    updateWindow,
    lendTab,
    returnTab,
    focusT3Window,
    getAgentContextSettings: vi.fn(async () => settings),
    setAgentContextSettings,
    bootstrapAgentProject,
  } as unknown as SlpBrowserBridge;

  return {
    bridge,
    updateWindow,
    lendTab,
    returnTab,
    focusT3Window,
    setAgentContextSettings,
    bootstrapAgentProject,
    settings: () => settings,
    emitStoreChanged,
  };
}
