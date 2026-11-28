import {
  AGENT_DRIVING_WINDOW_MS,
  type AgentActivitySnapshot,
  BROWSER_TITLE_MAX_LENGTH,
  type BrowserProfile,
  type BrowserSettings,
  type BrowserStoreSnapshot,
  type BrowserWindowId,
  DEFAULT_BROWSER_PROFILE_ID,
  type AgentInventory,
  type AgentInventoryItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export interface InventoryInput {
  readonly revision: number;
  readonly snapshot: BrowserStoreSnapshot;
  readonly profiles: ReadonlyArray<BrowserProfile>;
  readonly settings: Pick<BrowserSettings, "localLendApproval" | "outsideLendApproval">;
  readonly focusedWindowId: BrowserWindowId | null;
  readonly agentInputAt: (tabId: string) => number | null;
}

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

/** What the browser environment's server may know about the user's tabs, rebuilt on every change. */
export const buildInventory = (input: InventoryInput): AgentInventory => {
  const { snapshot } = input;
  const live = new Map(snapshot.live.map((state) => [state.itemId, state]));
  const spaceProfile = new Map(snapshot.spaces.map((space) => [space.id, space.profileId]));
  const shownItems = new Set(
    snapshot.windows.flatMap((window) =>
      window.activeItemId === null ? [] : [window.activeItemId],
    ),
  );
  const shownSpaces = new Set(
    snapshot.windows.flatMap((window) =>
      window.activeSpaceId === null ? [] : [window.activeSpaceId],
    ),
  );
  const focused =
    snapshot.windows.find((window) => window.id === input.focusedWindowId) ??
    snapshot.windows.find((window) => window.activeItemId !== null) ??
    null;
  const favoriteProfile =
    (focused?.activeSpaceId == null ? undefined : spaceProfile.get(focused.activeSpaceId)) ??
    DEFAULT_BROWSER_PROFILE_ID;
  const items: AgentInventoryItem[] = snapshot.items
    .filter((item) => item.kind !== "folder" && item.archivedAt === null)
    .map((item) => {
      const tabId = live.get(item.id)?.tabId ?? null;
      const inputAt = tabId === null ? null : input.agentInputAt(tabId);
      return {
        itemId: item.id,
        spaceId: item.spaceId,
        kind: item.kind,
        title: (item.customTitle ?? item.title).slice(0, BROWSER_TITLE_MAX_LENGTH),
        url: item.url,
        profileId:
          item.spaceId === null
            ? (item.profileId ?? favoriteProfile)
            : (spaceProfile.get(item.spaceId) ?? DEFAULT_BROWSER_PROFILE_ID),
        tabId,
        shown: shownItems.has(item.id),
        archived: false,
        lastAgentInputAt: inputAt === null ? null : iso(inputAt),
      };
    });
  return {
    revision: input.revision,
    spaces: snapshot.spaces.map((space) => ({
      id: space.id,
      name: space.name,
      profileId: space.profileId,
      shownInWindow: shownSpaces.has(space.id),
    })),
    profiles: input.profiles,
    items,
    current:
      focused === null || focused.activeItemId === null
        ? null
        : { windowId: focused.id, itemId: focused.activeItemId },
    localLendApproval: input.settings.localLendApproval,
    outsideLendApproval: input.settings.outsideLendApproval,
  };
};

/** The server's view, with `driving` taken from this machine's own record of agent input. */
export const withLocalDriving = (
  activity: AgentActivitySnapshot,
  agentInputAt: (tabId: string) => number | null,
  now: number,
): AgentActivitySnapshot => {
  const driving = (tabId: string, fallback: boolean) => {
    const at = agentInputAt(tabId);
    return at === null ? fallback : now - at <= AGENT_DRIVING_WINDOW_MS;
  };
  return {
    ...activity,
    leases: activity.leases.map((lease) => {
      const at = agentInputAt(lease.tabId);
      return {
        ...lease,
        driving: driving(lease.tabId, lease.driving),
        lastAgentInputAt: at === null ? lease.lastAgentInputAt : iso(at),
      };
    }),
    backgroundTabs: activity.backgroundTabs.map((tab) => ({
      ...tab,
      driving: driving(tab.tabId, tab.driving),
    })),
  };
};

export const isAgentActive = (activity: AgentActivitySnapshot) =>
  activity.leases.length > 0 || activity.backgroundTabs.length > 0;

export const isAgentDriving = (activity: AgentActivitySnapshot) =>
  activity.leases.some((lease) => lease.driving) ||
  activity.backgroundTabs.some((tab) => tab.driving);
