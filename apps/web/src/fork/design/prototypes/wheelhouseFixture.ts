import type {
  BrowserItem,
  BrowserItemId,
  BrowserStoreSnapshot,
  PreviewTabId,
  Space,
  SpaceId,
} from "@t3tools/contracts";

import { createFakeBrowserSnapshot } from "../../browser/shell/fakeBridge";

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends readonly (infer U)[] ? U[] : T[K] };

const SPACE_DRESS: Record<string, { name: string; icon: string; color: string }> = {
  work: { name: "Work", icon: "🛠️", color: "#4152d6" },
  operations: { name: "Favor", icon: "🌍", color: "#2f9a62" },
  clients: { name: "Church", icon: "⛪", color: "#d18a1c" },
  research: { name: "Research", icon: "🔎", color: "#3d78c9" },
  personal: { name: "Personal", icon: "🏡", color: "#d4577c" },
  media: { name: "Host", icon: "🖥️", color: "#6b7080" },
  labs: { name: "Labs", icon: "🧪", color: "#c9a400" },
};

const TILE_COLORS: Record<string, string> = {
  Gmail: "#d4483b",
  Workspace: "#4152d6",
  Chat: "#1f8a66",
  Keystone: "#2b2f3a",
  Calendar: "#2d68b7",
  Drive: "#c9a400",
  Search: "#7a4ad6",
  GitHub: "#24292f",
};

function tileIcon(title: string, color = TILE_COLORS[title] ?? "#4152d6") {
  const letter = title.slice(0, 1).toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="${color}"/><text x="16" y="21.5" text-anchor="middle" font-family="Segoe UI, Inter, Arial" font-size="15" font-weight="700" fill="#fff">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const ITEM_DRESS: Record<
  string,
  { title: string; url: string | null; color?: string; customTitle?: string | null }
> = {
  "fav-github": { title: "Gmail", url: "https://mail.google.com/" },
  "fav-linear": { title: "Workspace", url: "https://app.keystonecloud.ai/" },
  "fav-notion": { title: "Chat", url: "https://app.keystonecloud.ai/team-chat" },
  "fav-figma": { title: "Keystone", url: "https://mcp.keystonecloud.ai/" },
  "fav-gmail": { title: "Calendar", url: "https://calendar.google.com/" },
  "fav-calendar": { title: "Drive", url: "https://drive.google.com/" },
  "fav-slack": { title: "Search", url: "https://search.example/" },
  "fav-vercel": { title: "GitHub", url: "https://github.com/keystonecloud" },
  "pin-t3": {
    title: "Today's tasks",
    url: "https://app.keystonecloud.ai/today",
    color: "#4152d6",
  },
  "pin-docs": {
    title: "#harbor-line-electric",
    url: "https://app.keystonecloud.ai/team-chat/harbor-line",
    color: "#1f8a66",
  },
  "folder-build": { title: "Clients", url: null },
  "pin-ci": {
    title: "Harbor Line Electric",
    url: "https://harborlineelectric.com/",
    color: "#e0a400",
  },
  "pin-local": {
    title: "Gulfside Plumbing",
    url: "https://gulfsideplumbing.com/",
    color: "#2d68b7",
  },
  "folder-live": { title: "Unanswered reviews", url: null },
  "pin-review": {
    title: "Harbor Line: 3 new reviews",
    url: "https://business.example/harbor-line/reviews",
    color: "#d4483b",
  },
  "pin-deploy": {
    title: "Search performance",
    url: "https://search.example/performance",
    color: "#7a4ad6",
  },
  "today-shell": {
    title: "Harbor Line Electric | Licensed electricians in Tampa Bay",
    url: "https://harborlineelectric.com/",
    color: "#e0a400",
    customTitle: null,
  },
  "today-arc": {
    title: "Reviews: Harbor Line Electric",
    url: "https://business.example/harbor-line/reviews",
    color: "#d4483b",
  },
  "today-electron": {
    title: "Search performance: last 28 days",
    url: "https://search.example/performance",
    color: "#7a4ad6",
  },
  "today-design": {
    title: "Keystone digest, Tuesday",
    url: "https://wheelhouse.local/digest",
    color: "#6b7080",
  },
  "today-operations": {
    title: "Donor pipeline | Favor",
    url: "https://favor.example/pipeline",
    color: "#2f9a62",
  },
  "today-clients": {
    title: "Sunday run sheet",
    url: "https://church.example/sunday",
    color: "#d18a1c",
  },
  "today-research": {
    title: "Electron backgroundMaterial",
    url: "https://www.electronjs.org/docs/latest/api/base-window",
    color: "#3d78c9",
  },
  "today-personal": {
    title: "Family calendar",
    url: "https://calendar.google.com/",
    color: "#d4577c",
  },
  "today-media": {
    title: "Wheelhouse Server bench",
    url: "https://lewis.local/bench",
    color: "#6b7080",
  },
  "today-labs": {
    title: "Office view sketch",
    url: "https://lewis.local/office",
    color: "#c9a400",
  },
};

export interface FixtureOptions {
  readonly activeSpace?: string;
  readonly activeItem?: string;
  readonly split?: boolean;
  readonly panelOpen?: boolean;
}

export function wheelhouseSnapshot(options: FixtureOptions = {}): BrowserStoreSnapshot {
  const base = createFakeBrowserSnapshot() as unknown as Mutable<BrowserStoreSnapshot>;
  const spaces = base.spaces.map((space) => {
    const dress = SPACE_DRESS[space.id];
    return dress ? ({ ...space, ...dress } as Space) : space;
  });
  const items = base.items.map((item) => {
    const dress = ITEM_DRESS[item.id];
    if (!dress) return item;
    const favicon = dress.url ? tileIcon(dress.title, dress.color) : null;
    return {
      ...item,
      title: dress.title,
      url: dress.url,
      pinnedUrl: item.pinnedUrl ? dress.url : null,
      customTitle: dress.customTitle === undefined ? null : dress.customTitle,
      faviconUrl: favicon,
      liveFolder: item.liveFolder
        ? { provider: "keystone", query: "gbp unanswered reviews" }
        : null,
    } as BrowserItem;
  });
  const windowState = base.windows[0];
  if (!windowState) throw new Error("Fixture window missing");
  const activeSpaceId = (options.activeSpace ?? "work") as SpaceId;
  const activeItemId = (options.activeItem ?? "today-shell") as BrowserItemId;
  const liveIds = items
    .filter((item) => item.kind === "today" || item.kind === "pinned")
    .map((item) => item.id);
  const splits = options.split
    ? [
        {
          id: "split-review" as BrowserStoreSnapshot["splits"][number]["id"],
          spaceId: "work" as SpaceId,
          layout: "row" as const,
          paneItemIds: ["today-shell", "today-arc"] as BrowserItemId[],
          ratios: [0.56, 0.44],
        },
      ]
    : [];
  return {
    ...base,
    spaces,
    items,
    splits,
    windows: [
      { ...windowState, activeSpaceId, activeItemId, panelOpen: options.panelOpen ?? false },
    ],
    live: liveIds.map((itemId) => ({
      itemId,
      tabId: `tab-${itemId}` as PreviewTabId,
      windowId: windowState.id,
      loading: false,
      audible: false,
      muted: false,
      canGoBack: true,
      canGoForward: false,
    })),
  } as BrowserStoreSnapshot;
}
