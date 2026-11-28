import {
  DEFAULT_BROWSER_SETTINGS,
  SLP_BROWSER_CONTRACT_VERSION,
  SLP_BROWSER_EVENTS,
  SLP_BROWSER_INVOKE,
  type BrowserHistoryMatch,
  type BrowserItem,
  type BrowserItemId,
  type BrowserStoreChange,
  type BrowserStoreEvent,
  type BrowserStoreSnapshot,
  type BrowserWindowId,
  type CreateItemInput,
  type PreviewTabId,
  type Space,
  type SpaceId,
  type SlpBrowserBridge,
  type SlpBrowserEventName,
  type SlpBrowserInvokeName,
  type SplitId,
  type WindowChromeState,
} from "@t3tools/contracts";

type Writable<T> = T extends string | number | boolean | null | undefined
  ? T
  : T extends readonly (infer U)[]
    ? Writable<U>[]
    : T extends object
      ? { -readonly [K in keyof T]: Writable<T[K]> }
      : T;
type FakeSnapshot = Writable<BrowserStoreSnapshot>;

const itemId = (value: string) => value as BrowserItemId;
const spaceId = (value: string) => value as SpaceId;
const windowId = (value: string) => value as BrowserWindowId;
const at = (hour: number) => `2026-11-16T${String(hour).padStart(2, "0")}:00:00.000Z`;

function makeSpace(
  id: string,
  name: string,
  icon: string,
  color: string,
  position: number,
  profileId = "default",
): Space {
  return {
    id: spaceId(id),
    name,
    icon,
    color,
    position,
    profileId: profileId as Space["profileId"],
    archiveAfterMs: 43_200_000,
    searchEngine: "google",
    createdAt: at(8),
  };
}

function faviconFor(title: string) {
  const palette = [
    "#24292f",
    "#635bff",
    "#ea4335",
    "#0b66c2",
    "#3b82c4",
    "#e9573f",
    "#6a5af9",
    "#20a464",
  ];
  const color =
    palette[[...title].reduce((sum, char) => sum + char.charCodeAt(0), 0) % palette.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/><text x="16" y="21" text-anchor="middle" font-family="Arial" font-size="15" font-weight="700" fill="white">${title.slice(0, 1)}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function makeItem(
  id: string,
  kind: BrowserItem["kind"],
  title: string,
  url: string | null,
  position: number,
  options: Partial<BrowserItem> = {},
): BrowserItem {
  return {
    id: itemId(id),
    kind,
    spaceId: kind === "favorite" ? null : spaceId("work"),
    profileId: kind === "favorite" ? ("default" as BrowserItem["profileId"]) : null,
    liveFolder: null,
    parentId: null,
    position,
    url,
    title,
    customTitle: null,
    faviconUrl: url ? faviconFor(title) : null,
    pinnedUrl: kind === "favorite" || kind === "pinned" ? url : null,
    keepAwake: false,
    collapsed: false,
    openerItemId: null,
    createdAt: at(9),
    lastShownAt: at(15),
    archivedAt: null,
    ...options,
  } as BrowserItem;
}

export function createFakeBrowserSnapshot(id = "main"): BrowserStoreSnapshot {
  const activeWindowId = windowId(id);
  const spaces = [
    makeSpace("work", "Work", "💼", "#5865d8", 0),
    makeSpace("operations", "Operations", "⚡", "#b26a22", 1, "profile-1"),
    makeSpace("clients", "Clients", "◆", "#b34f6d", 2, "profile-4"),
    makeSpace("research", "Research", "🔎", "#258268", 3, "profile-6"),
    makeSpace("personal", "Personal", "🏡", "#2785a3", 4),
    makeSpace("media", "Media", "🎧", "#8656a8", 5, "profile-7"),
    makeSpace("labs", "Labs", "🧪", "#b65082", 6, "profile-8"),
  ];
  const favoritesData: [string, string, string][] = [
    ["fav-github", "GitHub", "https://github.com/mantrakp04"],
    ["fav-linear", "Linear", "https://linear.app/"],
    ["fav-notion", "Notion", "https://www.notion.so/"],
    ["fav-figma", "Figma", "https://www.figma.com/"],
    ["fav-gmail", "Gmail", "https://mail.google.com/"],
    ["fav-calendar", "Calendar", "https://calendar.google.com/"],
    ["fav-slack", "Slack", "https://app.slack.com/"],
    ["fav-vercel", "Vercel", "https://vercel.com/"],
  ];
  const favorites = favoritesData.map(([id, title, url], index) =>
    makeItem(id, "favorite", title, url, index),
  );
  const pinned = [
    makeItem("pin-t3", "pinned", "T3 Code", "https://github.com/pingdotgg/t3code", 0),
    makeItem("pin-docs", "pinned", "Browser architecture", "https://docs.t3.codes/", 1),
    makeItem("folder-build", "folder", "Build", null, 2),
    makeItem("pin-ci", "pinned", "CI runs", "https://github.com/actions", 0, {
      parentId: itemId("folder-build"),
    }),
    makeItem("pin-local", "pinned", "Local preview", "http://localhost:5733", 1, {
      parentId: itemId("folder-build"),
    }),
    makeItem("folder-live", "folder", "Team activity", null, 3, {
      liveFolder: { provider: "github", query: "repo:t3tools/t3code is:pr updated:>=2026-11-16" },
    }),
    makeItem(
      "pin-review",
      "pinned",
      "Reviews awaiting me",
      "https://github.com/pulls/review-requested",
      0,
      {
        parentId: itemId("folder-live"),
      },
    ),
    makeItem("pin-deploy", "pinned", "Deployments", "https://vercel.com/dashboard", 4),
  ];
  const today = [
    makeItem(
      "today-shell",
      "today",
      "Wheelhouse shell",
      "https://github.com/mantrakp04/t3code",
      0,
      {
        customTitle: "Browser shell",
      },
    ),
    makeItem(
      "today-arc",
      "today",
      "Arc sidebar reference",
      "https://github.com/mantrakp04/ardia",
      1,
      {
        lastShownAt: at(14),
      },
    ),
    makeItem(
      "today-electron",
      "today",
      "Electron webview documentation",
      "https://www.electronjs.org/docs/latest/api/webview-tag",
      2,
      {
        lastShownAt: at(13),
      },
    ),
    makeItem(
      "today-design",
      "today",
      "Space themes and keyboard navigation",
      "https://www.nngroup.com/articles/keyboard-shortcuts/",
      3,
      {
        lastShownAt: at(12),
      },
    ),
  ];
  const otherSpaceItems = spaces.slice(1).map((space, index) =>
    makeItem(
      `today-${space.id}`,
      "today",
      `${space.name} dashboard`,
      `https://${space.id}.keystonecloud.ai/`,
      0,
      {
        spaceId: space.id,
        lastShownAt: at(11 - index),
      },
    ),
  );
  const items = [...favorites, ...pinned, ...today, ...otherSpaceItems];
  return {
    revision: 1,
    spaces,
    items,
    splits: [],
    windows: [
      {
        id: activeWindowId,
        kind: "browser",
        bounds: { x: 80, y: 60, width: 1280, height: 800 },
        maximized: false,
        activeSpaceId: spaceId("work"),
        activeItemId: itemId("today-shell"),
        sidebarWidth: 240,
        sidebarCollapsed: false,
        panelOpen: false,
        panelWidth: 420,
        panelThread: null,
      },
    ],
    live: today.slice(0, 3).map((item, index) => ({
      itemId: item.id,
      tabId: `tab-${item.id}` as PreviewTabId,
      windowId: activeWindowId,
      loading: false,
      audible: index === 2,
      muted: false,
      canGoBack: index > 0,
      canGoForward: false,
    })),
  };
}

const fakeHistory: BrowserHistoryMatch[] = [
  {
    url: "https://www.electronjs.org/docs/latest/api/web-contents",
    title: "WebContents | Electron",
    lastVisitedAt: at(15),
    visitCount: 42,
    typedCount: 3,
  },
  {
    url: "https://react.dev/reference/react/useEffect",
    title: "useEffect - React",
    lastVisitedAt: at(14),
    visitCount: 31,
    typedCount: 1,
  },
  {
    url: "https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events",
    title: "Pointer events - MDN",
    lastVisitedAt: at(13),
    visitCount: 18,
    typedCount: 0,
  },
  {
    url: "https://www.nngroup.com/articles/progressive-disclosure/",
    title: "Progressive Disclosure",
    lastVisitedAt: at(12),
    visitCount: 9,
    typedCount: 2,
  },
];

export function createFakeLittleBrowserSnapshot(id = "little"): BrowserStoreSnapshot {
  const snapshot = createFakeBrowserSnapshot(id) as FakeSnapshot;
  const littleWindow = snapshot.windows[0];
  if (!littleWindow) return snapshot;
  littleWindow.kind = "little";
  littleWindow.activeItemId = itemId("today-electron");
  littleWindow.activeSpaceId = spaceId("work");
  littleWindow.bounds = { x: 160, y: 90, width: 900, height: 640 };
  snapshot.live = snapshot.live.filter((live) => live.itemId === littleWindow.activeItemId);
  return snapshot;
}

interface FakeCall {
  readonly name: SlpBrowserInvokeName;
  readonly input: unknown;
}

export function createFakeSlpBrowserBridge(initial = createFakeBrowserSnapshot()) {
  let snapshot = structuredClone(initial) as FakeSnapshot;
  let archived: FakeSnapshot["items"] = [];
  const closed: FakeSnapshot["items"] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const calls: FakeCall[] = [];
  let chromeState: WindowChromeState = { material: "solid", captionOverlay: false };
  let nextItemNumber = 1;

  const emit = <K extends SlpBrowserEventName>(
    name: K,
    payload: (typeof SLP_BROWSER_EVENTS)[K]["payload"]["Type"],
  ) => {
    for (const listener of listeners.get(name) ?? []) listener(payload);
  };

  const commit = (mutate: (next: FakeSnapshot) => void) => {
    const previous = snapshot;
    const next = structuredClone(previous) as FakeSnapshot;
    mutate(next);
    next.revision = previous.revision + 1;
    const changes: BrowserStoreChange[] = [
      { _tag: "SpacesUpserted", spaces: next.spaces },
      { _tag: "ItemsUpserted", items: next.items },
      { _tag: "SplitsUpserted", splits: next.splits },
      { _tag: "WindowsUpserted", windows: next.windows },
      { _tag: "LiveUpserted", live: next.live },
    ];
    const removedSpaceIds = previous.spaces
      .filter((space) => !next.spaces.some((item) => item.id === space.id))
      .map((space) => space.id);
    const removedItemIds = previous.items
      .filter((item) => !next.items.some((nextItem) => nextItem.id === item.id))
      .map((item) => item.id);
    const removedSplitIds = previous.splits
      .filter((split) => !next.splits.some((item) => item.id === split.id))
      .map((split) => split.id);
    const removedWindowIds = previous.windows
      .filter((window) => !next.windows.some((item) => item.id === window.id))
      .map((window) => window.id);
    if (removedSpaceIds.length) changes.push({ _tag: "SpacesRemoved", spaceIds: removedSpaceIds });
    if (removedItemIds.length) changes.push({ _tag: "ItemsRemoved", itemIds: removedItemIds });
    if (removedSplitIds.length) changes.push({ _tag: "SplitsRemoved", splitIds: removedSplitIds });
    if (removedWindowIds.length)
      changes.push({ _tag: "WindowsRemoved", windowIds: removedWindowIds });
    snapshot = next;
    const event: BrowserStoreEvent = { revision: next.revision, changes };
    emit("storeChanged", event);
  };

  const activate = (targetWindowId: BrowserWindowId, targetItemId: BrowserItemId) => {
    let tabId = "";
    commit((next) => {
      const item = next.items.find((candidate) => candidate.id === targetItemId);
      const browserWindow = next.windows.find((candidate) => candidate.id === targetWindowId);
      if (!item || !browserWindow) throw new Error("Unknown item or window");
      const itemSpaceId = item.spaceId ?? browserWindow.activeSpaceId;
      let live = next.live.find((candidate) => candidate.itemId === item.id);
      if (!live) {
        live = {
          itemId: item.id,
          tabId: `tab-${item.id}` as PreviewTabId,
          windowId: targetWindowId,
          loading: false,
          audible: false,
          muted: false,
          canGoBack: false,
          canGoForward: false,
        };
        next.live.push(live);
      }
      live.windowId = targetWindowId;
      if (!live.tabId) throw new Error("Live item has no tab");
      browserWindow.activeItemId = item.id;
      if (itemSpaceId) browserWindow.activeSpaceId = itemSpaceId;
      item.lastShownAt = "2026-11-16T16:00:00.000Z";
      tabId = live.tabId;
    });
    return { itemId: targetItemId, tabId } as Awaited<ReturnType<SlpBrowserBridge["activateItem"]>>;
  };

  const implementations: Partial<Record<SlpBrowserInvokeName, unknown>> = {
    getSnapshot: async () => structuredClone(snapshot),
    createSpace: async (input: Parameters<SlpBrowserBridge["createSpace"]>[0]) => {
      const space = makeSpace(
        `space-${nextItemNumber++}`,
        input.name,
        input.icon ?? "✦",
        input.color ?? "#5865d8",
        snapshot.spaces.length,
        input.profileId,
      );
      commit((next) => next.spaces.push(space));
      return space;
    },
    updateSpace: async (input: Parameters<SlpBrowserBridge["updateSpace"]>[0]) => {
      let updated: Writable<Space> | undefined;
      commit((next) => {
        const space = next.spaces.find((candidate) => candidate.id === input.spaceId);
        if (!space) throw new Error("Unknown space");
        const { spaceId: _spaceId, ...values } = input;
        Object.assign(space, values);
        updated = space;
      });
      return structuredClone(updated);
    },
    moveSpace: async (input: Parameters<SlpBrowserBridge["moveSpace"]>[0]) => {
      commit((next) => {
        const ordered = next.spaces.toSorted((a, b) => a.position - b.position);
        const index = ordered.findIndex((space) => space.id === input.spaceId);
        if (index < 0) return;
        const [space] = ordered.splice(index, 1);
        if (!space) return;
        ordered.splice(input.index, 0, space);
        ordered.forEach((space, index) => {
          if (space) space.position = index;
        });
        next.spaces = ordered;
      });
    },
    createItem: async (input: CreateItemInput) => {
      const id = itemId(`item-${nextItemNumber++}`);
      const item = makeItem(
        id,
        input.kind,
        input.title ?? input.url ?? "New tab",
        input.url ?? null,
        input.index ?? Number.MAX_SAFE_INTEGER,
        {
          spaceId:
            input.kind === "favorite"
              ? null
              : (input.spaceId ?? snapshot.windows[0]?.activeSpaceId ?? spaceId("work")),
          parentId: input.parentId ?? null,
          customTitle: input.customTitle ?? null,
          openerItemId: input.openerItemId ?? null,
          ...(input.kind === "favorite" && input.profileId !== undefined
            ? { profileId: input.profileId }
            : {}),
          liveFolder: input.liveFolder ?? null,
        },
      );
      commit((next) => next.items.push(item));
      if (input.activateInWindowId) activate(input.activateInWindowId, item.id);
      return structuredClone(item);
    },
    updateItem: async (input: Parameters<SlpBrowserBridge["updateItem"]>[0]) => {
      let updated: Writable<BrowserItem> | undefined;
      commit((next) => {
        updated = next.items.find((item) => item.id === input.itemId);
        if (!updated) throw new Error("Unknown item");
        const { itemId: _itemId, ...values } = input;
        Object.assign(updated, values);
      });
      return structuredClone(updated);
    },
    moveItem: async (input: Parameters<SlpBrowserBridge["moveItem"]>[0]) => {
      let updated: Writable<BrowserItem> | undefined;
      commit((next) => {
        updated = next.items.find((item) => item.id === input.itemId);
        if (!updated) throw new Error("Unknown item");
        if (input.kind !== undefined) updated.kind = input.kind;
        if (input.spaceId !== undefined) updated.spaceId = input.spaceId;
        if (input.parentId !== undefined) updated.parentId = input.parentId;
        if (input.kind === "favorite") {
          updated.spaceId = null;
          updated.parentId = null;
        }
        updated.position = input.index;
        next.items
          .filter(
            (item) =>
              item.kind === updated?.kind &&
              item.spaceId === updated?.spaceId &&
              item.parentId === updated?.parentId &&
              item.id !== updated?.id,
          )
          .forEach((item) => {
            if (item.position >= input.index) item.position += 1;
          });
      });
      return structuredClone(updated);
    },
    archiveItems: async (input: Parameters<SlpBrowserBridge["archiveItems"]>[0]) => {
      const ids = new Set(input.itemIds);
      commit((next) => {
        const moving = next.items.filter((item) => ids.has(item.id));
        for (const item of moving) {
          item.archivedAt = "2026-11-16T16:00:00.000Z";
          archived.push(item);
        }
        next.items = next.items.filter((item) => !ids.has(item.id));
        next.live = next.live.filter((live) => !ids.has(live.itemId));
        for (const browserWindow of next.windows) {
          if (browserWindow.activeItemId && ids.has(browserWindow.activeItemId))
            browserWindow.activeItemId = null;
        }
      });
    },
    restoreItem: async (input: Parameters<SlpBrowserBridge["restoreItem"]>[0]) => {
      const item = archived.find((candidate) => candidate.id === input.itemId);
      if (!item) throw new Error("Archived item not found");
      archived = archived.filter((candidate) => candidate.id !== item.id);
      item.archivedAt = null;
      commit((next) => next.items.push(item));
      return item;
    },
    deleteItems: async (input: Parameters<SlpBrowserBridge["deleteItems"]>[0]) => {
      const ids = new Set(input.itemIds);
      commit((next) => {
        closed.push(...next.items.filter((item) => ids.has(item.id)));
        next.items = next.items.filter((item) => !ids.has(item.id));
        next.live = next.live.filter((live) => !ids.has(live.itemId));
        for (const browserWindow of next.windows)
          if (browserWindow.activeItemId && ids.has(browserWindow.activeItemId))
            browserWindow.activeItemId = null;
      });
    },
    resetItemToPinnedUrl: async (
      input: Parameters<SlpBrowserBridge["resetItemToPinnedUrl"]>[0],
    ) => {
      const item = snapshot.items.find((candidate) => candidate.id === input.itemId);
      if (!item) throw new Error("Unknown item");
      item.url = item.pinnedUrl;
      return structuredClone(item);
    },
    searchArchivedItems: async (input: Parameters<SlpBrowserBridge["searchArchivedItems"]>[0]) => {
      const query = input.query.toLowerCase();
      return archived
        .filter((item) => !query || `${item.title} ${item.url}`.toLowerCase().includes(query))
        .slice(0, input.limit ?? 50);
    },
    searchSuggestions: async () => [],
    createSplit: async (input: Parameters<SlpBrowserBridge["createSplit"]>[0]) => {
      const split = {
        id: `split-${nextItemNumber++}` as SplitId,
        spaceId: input.spaceId,
        layout: input.layout ?? "row",
        paneItemIds: [...input.paneItemIds],
        ratios: input.paneItemIds.map(() => 1 / input.paneItemIds.length),
      };
      commit((next) => next.splits.push(split));
      return split;
    },
    updateSplit: async (input: Parameters<SlpBrowserBridge["updateSplit"]>[0]) => {
      let updated: Writable<BrowserStoreSnapshot["splits"][number]> | undefined;
      commit((next) => {
        updated = next.splits.find((split) => split.id === input.splitId);
        if (!updated) return;
        const { splitId: _splitId, ...values } = input;
        Object.assign(updated, values);
      });
      if (!updated) throw new Error("Unknown split");
      return updated;
    },
    dissolveSplit: async (input: Parameters<SlpBrowserBridge["dissolveSplit"]>[0]) => {
      commit((next) => {
        next.splits = next.splits.filter((split) => split.id !== input.splitId);
      });
    },
    activateItem: async (input: Parameters<SlpBrowserBridge["activateItem"]>[0]) =>
      activate(input.windowId, input.itemId),
    wakeItem: async (input: Parameters<SlpBrowserBridge["wakeItem"]>[0]) => {
      const targetWindow = snapshot.windows.find((window) => window.id === initial.windows[0]?.id);
      return activate(targetWindow?.id ?? initial.windows[0]?.id ?? windowId("main"), input.itemId);
    },
    activateSpace: async (input: Parameters<SlpBrowserBridge["activateSpace"]>[0]) => {
      commit((next) => {
        const browserWindow = next.windows.find((window) => window.id === input.windowId);
        if (!browserWindow) return;
        browserWindow.activeSpaceId = input.spaceId;
        const active = next.items.find((item) => item.id === browserWindow.activeItemId);
        if (!active || (active.spaceId && active.spaceId !== input.spaceId)) {
          browserWindow.activeItemId =
            next.items.find((item) => item.spaceId === input.spaceId && item.kind === "today")
              ?.id ?? null;
        }
      });
    },
    sleepItem: async (input: Parameters<SlpBrowserBridge["sleepItem"]>[0]) => {
      commit((next) => {
        next.live = next.live.filter((live) => live.itemId !== input.itemId);
      });
    },
    reopenClosedItem: async () => {
      const item = closed.pop() ?? null;
      if (item) commit((next) => next.items.push(item));
      return item;
    },
    updateWindow: async (input: Parameters<SlpBrowserBridge["updateWindow"]>[0]) => {
      let updated: Writable<BrowserStoreSnapshot["windows"][number]> | undefined;
      commit((next) => {
        updated = next.windows.find((window) => window.id === input.windowId);
        if (!updated) throw new Error("Unknown window");
        const { windowId: _windowId, ...values } = input;
        Object.assign(updated, values);
      });
      return structuredClone(updated);
    },
    closeWindow: async (input: Parameters<SlpBrowserBridge["closeWindow"]>[0]) => {
      commit((next) => {
        next.windows = next.windows.filter((window) => window.id !== input.windowId);
        next.live = next.live.filter((live) => live.windowId !== input.windowId);
      });
    },
    setWindowChrome: async (_input: Parameters<SlpBrowserBridge["setWindowChrome"]>[0]) =>
      chromeState,
    moveLittleToSpace: async (input: Parameters<SlpBrowserBridge["moveLittleToSpace"]>[0]) => {
      const little = snapshot.windows.find((window) => window.id === input.littleWindowId);
      const item = snapshot.items.find((candidate) => candidate.id === little?.activeItemId);
      if (!item) throw new Error("Little Arc has no tab");
      commit((next) => {
        item.spaceId = input.spaceId;
        item.kind = "today";
        next.windows = next.windows.filter((window) => window.id !== input.littleWindowId);
      });
      return item;
    },
    searchHistory: async (input: Parameters<SlpBrowserBridge["searchHistory"]>[0]) => {
      const query = input.query.toLowerCase();
      return {
        matches: fakeHistory
          .filter((entry) => !query || `${entry.title} ${entry.url}`.toLowerCase().includes(query))
          .slice(0, input.limit ?? 50),
      };
    },
    getSettings: async () => DEFAULT_BROWSER_SETTINGS,
  };

  const methodRecord: Record<string, unknown> = {};
  for (const name of Object.keys(SLP_BROWSER_INVOKE) as SlpBrowserInvokeName[]) {
    const implementation = implementations[name];
    methodRecord[name] = async (input: unknown) => {
      calls.push({ name, input });
      if (!implementation) throw new Error(`Fake bridge method not implemented: ${name}`);
      return (implementation as (input: unknown) => unknown)(input);
    };
  }
  for (const name of Object.keys(SLP_BROWSER_EVENTS) as SlpBrowserEventName[]) {
    const listenerName = `on${name.charAt(0).toUpperCase()}${name.slice(1)}`;
    methodRecord[listenerName] = (listener: (payload: unknown) => void) => {
      const group = listeners.get(name) ?? new Set<(payload: unknown) => void>();
      group.add(listener);
      listeners.set(name, group);
      return () => group.delete(listener);
    };
  }
  const bridge = {
    contractVersion: SLP_BROWSER_CONTRACT_VERSION,
    ...methodRecord,
  } as SlpBrowserBridge;
  return {
    bridge,
    calls: calls as readonly FakeCall[],
    emit,
    setChromeState: (next: WindowChromeState) => {
      chromeState = next;
    },
    readSnapshot: () => structuredClone(snapshot) as BrowserStoreSnapshot,
    replaceSnapshot: (next: BrowserStoreSnapshot) => {
      snapshot = structuredClone(next) as FakeSnapshot;
    },
    archiveForTest: (item: BrowserItem) => {
      archived.push({ ...item, archivedAt: at(16) });
    },
  };
}
