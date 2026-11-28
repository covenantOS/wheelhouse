// @effect-diagnostics extendsNativeError:off - The parser is pure; callers catch this immediately.
/**
 * Arc's `StorableSidebar.json`, ported from Ardia's `packages/import/ios/Core/ArcSidebar.swift`.
 * Arc stores the sidebar as flat alternating `[id, object, id, object, ...]` arrays, so every
 * walk here goes through `pairs` or `objects` rather than a plain array map.
 */

export interface ArcLink {
  readonly kind: "link";
  readonly url: string;
  readonly title: string;
  readonly customTitle: string | null;
  readonly pageTitle: string | null;
  readonly lastActiveAt: number | null;
}

export interface ArcFolder {
  readonly kind: "folder";
  readonly title: string;
  /** Arc's automatic live folder, which has no children of its own. */
  readonly liveRole: "github-pull-requests" | "bitbucket-pull-requests" | null;
  readonly children: ReadonlyArray<ArcNode>;
}

export interface ArcSplit {
  readonly kind: "split";
  readonly title: string;
  readonly panes: ReadonlyArray<ArcLink>;
}

export type ArcNode = ArcLink | ArcFolder | ArcSplit;

export interface ArcTab {
  readonly url: string;
  readonly title: string;
  readonly customTitle: string | null;
  readonly lastActiveAt: number | null;
  /** Arc's split view id when the tab is one pane of a split. */
  readonly splitId: string | null;
}

export interface ArcSpace {
  readonly id: string;
  readonly name: string;
  readonly emoji: string | null;
  readonly icon: string | null;
  /** Arc's profile directory, such as `Default` or `Profile 1`. */
  readonly profileDirectory: string;
  readonly pinned: ReadonlyArray<ArcNode>;
  readonly today: ReadonlyArray<ArcTab>;
  /** `customInfo.windowTheme`, kept as JSON for the space colour. */
  readonly windowTheme: unknown;
}

export interface ArcSidebar {
  readonly spaces: ReadonlyArray<ArcSpace>;
  /** Favorites (Arc's top apps) per Arc profile directory. */
  readonly favorites: ReadonlyMap<string, ReadonlyArray<ArcTab>>;
}

/** @public */
export class ArcSidebarError extends Error {
  override readonly name = "ArcSidebarError";
}

const MAX_DEPTH = 64;
const MAX_THEME_DEPTH = 12;
const MAX_THEME_ARRAY = 4;
const MAX_THEME_KEYS = 32;
const MAX_THEME_STRING = 256;
const MAX_THEME_NODES = 2_048;
const MAX_THEME_BYTES = 64 * 1024;
/** Arc's `timeLastActiveAt` counts seconds from 2001-01-01, like a Core Data timestamp. */
const APPLE_EPOCH_OFFSET_SECONDS = 978_307_200;

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asObject = (value: unknown): JsonObject | undefined => (isObject(value) ? value : undefined);

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const asArray = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const objects = (value: unknown): ReadonlyArray<JsonObject> => asArray(value).filter(isObject);

const pairs = (value: unknown): ReadonlyArray<readonly [unknown, unknown]> => {
  const list = asArray(value);
  const out: Array<readonly [unknown, unknown]> = [];
  for (let index = 0; index + 1 < list.length; index += 2) {
    out.push([list[index], list[index + 1]] as const);
  }
  return out;
};

const mainContainer = (containers: ReadonlyArray<unknown>): JsonObject | undefined => {
  const boxes = containers.map((container) => asObject(container) ?? {});
  const holdsSidebar = (index: number) =>
    boxes[index]?.["spaces"] !== undefined || boxes[index]?.["items"] !== undefined;
  const after = (index: number, marker: string) =>
    index > 0 && boxes[index - 1]?.[marker] !== undefined;
  const preferred = boxes.findIndex((_, index) => holdsSidebar(index) && after(index, "global"));
  if (preferred >= 0) return boxes[preferred];
  const fallback = boxes.findIndex(
    (_, index) => holdsSidebar(index) && !after(index, "littleBrowser"),
  );
  return fallback >= 0 ? boxes[fallback] : undefined;
};

const profileDirectory = (value: unknown): string | undefined => {
  const profile = asObject(value);
  if (profile === undefined) return undefined;
  if (profile["default"] !== undefined) return "Default";
  const custom = asObject(asObject(profile["custom"])?.["_0"]);
  const directory = asString(custom?.["directoryBasename"]);
  return directory !== undefined && directory !== "" ? directory : undefined;
};

const containerIds = (space: JsonObject): ReadonlyMap<string, ReadonlyArray<string>> => {
  const out = new Map<string, Array<string>>();
  const add = (key: string, id: string) => {
    const existing = out.get(key) ?? [];
    if (!existing.includes(id)) existing.push(id);
    out.set(key, existing);
  };
  for (const [label, value] of pairs(space["newContainerIDs"])) {
    const id = asString(value);
    const key = isObject(label) ? Object.keys(label)[0] : undefined;
    if (id !== undefined && key !== undefined) add(key, id);
  }
  for (const [label, value] of pairs(space["containerIDs"])) {
    const key = asString(label);
    const id = asString(value);
    if (key !== undefined && id !== undefined) add(key, id);
  }
  return out;
};

const customTitle = (item: JsonObject): string | null => {
  const title = asString(item["title"]);
  return title !== undefined && title !== "" ? title : null;
};

const tabData = (item: JsonObject): JsonObject | undefined =>
  asObject(asObject(item["data"])?.["tab"]);

const toArcTab = (item: JsonObject, splitId: string | null): ArcTab | undefined => {
  const tab = tabData(item);
  const url = asString(tab?.["savedURL"]);
  if (tab === undefined || url === undefined || url === "") return undefined;
  const lastActive = asNumber(tab["timeLastActiveAt"]);
  return {
    url,
    title: asString(tab["savedTitle"]) ?? "",
    customTitle: customTitle(item),
    lastActiveAt:
      lastActive === undefined ? null : (lastActive + APPLE_EPOCH_OFFSET_SECONDS) * 1_000,
    splitId,
  };
};

const toArcLink = (item: JsonObject): ArcLink | undefined => {
  const tab = toArcTab(item, null);
  if (tab === undefined) return undefined;
  return {
    kind: "link",
    url: tab.url,
    title: tab.customTitle ?? tab.title,
    customTitle: tab.customTitle,
    pageTitle: tab.customTitle === null ? null : tab.title,
    lastActiveAt: tab.lastActiveAt,
  };
};

const isSplit = (item: JsonObject): boolean => asObject(item["data"])?.["splitView"] !== undefined;

const liveFolderRole = (list: unknown): ArcFolder["liveRole"] => {
  const live = asObject(list)?.["automaticLiveFolderData"];
  if (live === undefined) return null;
  const text = JSON.stringify(live).toLowerCase();
  if (text.includes("bitbucket")) return "bitbucket-pull-requests";
  if (text.includes("github")) return "github-pull-requests";
  return null;
};

class ItemIndex {
  readonly byId = new Map<string, JsonObject>();
  readonly adopted = new Map<string, Array<string>>();

  constructor(list: ReadonlyArray<JsonObject>) {
    const order: Array<string> = [];
    for (const item of list) {
      const id = asString(item["id"]);
      if (id === undefined) continue;
      if (!this.byId.has(id)) order.push(id);
      this.byId.set(id, item);
    }
    for (const id of order) {
      const parent = asString(this.byId.get(id)?.["parentID"]);
      if (parent === undefined || parent === id || !this.byId.has(parent)) continue;
      const siblings = this.adopted.get(parent) ?? [];
      siblings.push(id);
      this.adopted.set(parent, siblings);
    }
  }

  get(id: string): JsonObject | undefined {
    return this.byId.get(id);
  }

  /** Arc lists children in `childrenIds`; a child whose `parentID` points here but is missing from that list still belongs. */
  children(id: string): ReadonlyArray<string> {
    const listed = asArray(this.byId.get(id)?.["childrenIds"]).filter(
      (child): child is string => typeof child === "string" && this.byId.has(child),
    );
    const known = new Set(listed);
    const adopted = (this.adopted.get(id) ?? []).filter((child) => !known.has(child));
    return [...listed, ...adopted];
  }

  /** Today tabs follow `childrenIds` only, so an archived tab that still names the container stays out. */
  listed(id: string): ReadonlyArray<string> {
    return asArray(this.byId.get(id)?.["childrenIds"]).filter(
      (child): child is string => typeof child === "string" && this.byId.has(child),
    );
  }
}

const pinnedTree = (
  containerId: string,
  items: ItemIndex,
  seen: Set<string>,
  depth = 0,
): ReadonlyArray<ArcNode> => {
  if (depth >= MAX_DEPTH || items.get(containerId) === undefined) return [];
  if (seen.has(containerId)) return [];
  seen.add(containerId);
  const out: Array<ArcNode> = [];
  for (const id of items.children(containerId)) {
    const item = items.get(id);
    if (item === undefined) continue;
    const data = asObject(item["data"]) ?? {};
    const link = toArcLink(item);
    if (link !== undefined) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(link);
      continue;
    }
    const liveRole = liveFolderRole(data["list"]);
    if (liveRole !== null) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        kind: "folder",
        title: customTitle(item) ?? "Pull Requests",
        liveRole,
        children: [],
      });
      continue;
    }
    if (data["list"] !== undefined) {
      const children = pinnedTree(id, items, seen, depth + 1);
      out.push({
        kind: "folder",
        title: customTitle(item) ?? "Folder",
        liveRole: null,
        children,
      });
      continue;
    }
    if (isSplit(item)) {
      const panes = pinnedTree(id, items, seen, depth + 1);
      if (panes.length >= 2 && panes.every((pane) => pane.kind === "link")) {
        out.push({
          kind: "split",
          title: customTitle(item) ?? "",
          panes: panes as ReadonlyArray<ArcLink>,
        });
      } else {
        out.push(...panes);
      }
    }
  }
  return out;
};

const flatTabs = (
  containerId: string,
  items: ItemIndex,
  seen: Set<string>,
  options: { readonly splits: boolean },
  depth = 0,
): ReadonlyArray<ArcTab> => {
  if (depth >= MAX_DEPTH || items.get(containerId) === undefined) return [];
  if (seen.has(containerId)) return [];
  seen.add(containerId);
  const out: Array<ArcTab> = [];
  for (const id of items.listed(containerId)) {
    const item = items.get(id);
    if (item === undefined) continue;
    const tab = toArcTab(item, null);
    if (tab !== undefined) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(tab);
      continue;
    }
    const inner = flatTabs(id, items, seen, options, depth + 1);
    if (
      options.splits &&
      isSplit(item) &&
      inner.length >= 2 &&
      inner.every((pane) => pane.splitId === null)
    ) {
      for (const pane of inner) out.push({ ...pane, splitId: id });
    } else {
      out.push(...inner);
    }
  }
  return out;
};

const emojiOf = (icon: JsonObject | undefined): string | null => {
  const emojiV2 = asString(icon?.["emoji_v2"]);
  if (emojiV2 !== undefined && emojiV2 !== "") return emojiV2;
  const emoji = icon?.["emoji"];
  if (typeof emoji === "string" && emoji !== "") return emoji;
  if (typeof emoji === "number") {
    const codePoint = emoji;
    if (Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
      return String.fromCodePoint(codePoint);
    }
  }
  return null;
};

interface ThemeBudget {
  nodes: number;
  bytes: number;
}

const boundedTheme = (value: unknown, depth: number, budget: ThemeBudget): unknown => {
  if (depth >= MAX_THEME_DEPTH) return undefined;
  budget.nodes -= 1;
  budget.bytes -= 8;
  if (budget.nodes < 0 || budget.bytes < 0) return undefined;
  if (isObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > MAX_THEME_KEYS) return undefined;
    const out: JsonObject = {};
    for (const key of keys.sort()) {
      if (key.length > MAX_THEME_STRING) return undefined;
      budget.bytes -= key.length;
      if (budget.bytes < 0) return undefined;
      const child = boundedTheme(value[key], depth + 1, budget);
      if (child !== undefined) out[key] = child;
      if (budget.nodes < 0 || budget.bytes < 0) return undefined;
    }
    return out;
  }
  if (Array.isArray(value)) {
    const out: Array<unknown> = [];
    for (const entry of value.slice(0, MAX_THEME_ARRAY)) {
      const child = boundedTheme(entry, depth + 1, budget);
      if (child !== undefined) out.push(child);
      if (budget.nodes < 0 || budget.bytes < 0) return undefined;
    }
    return out;
  }
  if (typeof value === "string") {
    const cut = value.slice(0, MAX_THEME_STRING);
    budget.bytes -= cut.length;
    return budget.bytes < 0 ? undefined : cut;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  return undefined;
};

const boundedWindowTheme = (value: unknown): unknown => {
  const budget: ThemeBudget = { nodes: MAX_THEME_NODES, bytes: MAX_THEME_BYTES };
  const bounded = boundedTheme(value, 0, budget);
  if (bounded === undefined || budget.nodes < 0 || budget.bytes < 0) return undefined;
  return bounded;
};

const hexColor = (value: unknown): string | null => {
  const color = asObject(value);
  const red = asNumber(color?.["red"]);
  const green = asNumber(color?.["green"]);
  const blue = asNumber(color?.["blue"]);
  if (red === undefined || green === undefined || blue === undefined) return null;
  const channel = (component: number) =>
    Math.max(0, Math.min(255, Math.round(component * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(red)}${channel(green)}${channel(blue)}`;
};

const firstColor = (value: unknown, depth: number): string | null => {
  if (depth >= MAX_THEME_DEPTH) return null;
  const direct = hexColor(value);
  if (direct !== null) return direct;
  if (isObject(value)) {
    for (const key of Object.keys(value).sort()) {
      const found = firstColor(value[key], depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = firstColor(entry, depth + 1);
      if (found !== null) return found;
    }
  }
  return null;
};

/** The space's accent colour: Arc's mid tone when the theme has one, else its first colour. */
export const spaceColor = (windowTheme: unknown): string | null => {
  const palette = asObject(asObject(windowTheme)?.["primaryColorPalette"]);
  const midTone = hexColor(palette?.["midTone"]);
  return midTone ?? firstColor(windowTheme, 0);
};

export const parseArcSidebar = (text: string): ArcSidebar => {
  let top: unknown;
  try {
    top = JSON.parse(text);
  } catch {
    throw new ArcSidebarError("StorableSidebar.json is not valid JSON");
  }
  const sidebar = asObject(asObject(top)?.["sidebar"]);
  const containers = asArray(sidebar?.["containers"]);
  if (sidebar === undefined || containers.length === 0) {
    throw new ArcSidebarError("StorableSidebar.json is not an Arc sidebar");
  }
  const box = mainContainer(containers);
  if (box === undefined) return { spaces: [], favorites: new Map() };

  const items = new ItemIndex(objects(box["items"]));
  const spaces: Array<ArcSpace> = [];
  let untitled = 0;
  for (const space of objects(box["spaces"])) {
    const id = asString(space["id"]);
    if (id === undefined) continue;
    const roots = containerIds(space);
    const seen = new Set<string>();
    const pinned = (roots.get("pinned") ?? []).flatMap((root) => pinnedTree(root, items, seen));
    const today = (roots.get("unpinned") ?? []).flatMap((root) =>
      flatTabs(root, items, seen, { splits: true }),
    );
    const info = asObject(space["customInfo"]);
    const icon = asObject(info?.["iconType"]);
    const title = asString(space["title"]);
    const name =
      title !== undefined && title !== ""
        ? title
        : (() => {
            untitled += 1;
            return `Space ${untitled}`;
          })();
    spaces.push({
      id,
      name,
      emoji: emojiOf(icon),
      icon: asString(icon?.["icon"]) ?? null,
      profileDirectory: profileDirectory(space["profile"]) ?? "Default",
      pinned,
      today,
      windowTheme: boundedWindowTheme(info?.["windowTheme"]),
    });
  }

  const favorites = new Map<string, Array<ArcTab>>();
  for (const [descriptor, container] of pairs(box["topAppsContainerIDs"])) {
    const directory = profileDirectory(descriptor);
    const containerId = asString(container);
    if (directory === undefined || containerId === undefined) continue;
    const tabs = flatTabs(containerId, items, new Set(), { splits: false });
    if (tabs.length === 0) continue;
    favorites.set(directory, [...(favorites.get(directory) ?? []), ...tabs]);
  }

  return { spaces, favorites };
};

export const countPinnedTopLevel = (sidebar: ArcSidebar): number =>
  sidebar.spaces.reduce((total, space) => total + space.pinned.length, 0);

export const countFolders = (sidebar: ArcSidebar): number => {
  const walk = (nodes: ReadonlyArray<ArcNode>): number =>
    nodes.reduce(
      (total, node) =>
        total +
        (node.kind === "folder"
          ? 1 + walk(node.children)
          : node.kind === "split"
            ? walk(node.panes)
            : 0),
      0,
    );
  return sidebar.spaces.reduce((total, space) => total + walk(space.pinned), 0);
};

export const countFavorites = (sidebar: ArcSidebar): number => {
  let total = 0;
  for (const tabs of sidebar.favorites.values()) total += tabs.length;
  return total;
};

export const countTodayTabs = (sidebar: ArcSidebar): number =>
  sidebar.spaces.reduce((total, space) => total + space.today.length, 0);

/** Every Arc profile the import needs: one per space, plus any profile holding favorites. */
export const arcProfileDirectories = (sidebar: ArcSidebar): ReadonlyArray<string> => {
  const directories = new Set<string>();
  for (const space of sidebar.spaces) directories.add(space.profileDirectory);
  for (const directory of sidebar.favorites.keys()) directories.add(directory);
  return [...directories].sort();
};
