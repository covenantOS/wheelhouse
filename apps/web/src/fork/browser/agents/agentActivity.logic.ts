import type {
  AgentActivitySnapshot,
  AgentBackgroundTab,
  AgentHandoff,
  AgentLease,
  AgentLendRequest,
  AgentPrincipalDisplay,
  AgentStoppingTab,
  BrowserItemId,
} from "@t3tools/contracts";

export const EMPTY_ACTIVITY: AgentActivitySnapshot = { leases: [], backgroundTabs: [] };

export interface AgentRequestsState {
  readonly lendRequests: ReadonlyArray<AgentLendRequest>;
  readonly handoffs: ReadonlyArray<AgentHandoff>;
}

export const EMPTY_REQUESTS: AgentRequestsState = { lendRequests: [], handoffs: [] };

export type AgentRequestEvent =
  | { readonly type: "lendRequest"; readonly request: AgentLendRequest }
  | { readonly type: "lendRequestSettled"; readonly requestId: string }
  | { readonly type: "handoff"; readonly handoff: AgentHandoff }
  | { readonly type: "handoffSettled"; readonly handoffId: string };

export const applyRequestEvent = (
  state: AgentRequestsState,
  event: AgentRequestEvent,
): AgentRequestsState => {
  switch (event.type) {
    case "lendRequest":
      return {
        ...state,
        lendRequests: [
          ...state.lendRequests.filter((request) => request.requestId !== event.request.requestId),
          event.request,
        ],
      };
    case "lendRequestSettled":
      return {
        ...state,
        lendRequests: state.lendRequests.filter((request) => request.requestId !== event.requestId),
      };
    case "handoff":
      return {
        ...state,
        handoffs: [
          ...state.handoffs.filter((handoff) => handoff.handoffId !== event.handoff.handoffId),
          event.handoff,
        ],
      };
    case "handoffSettled":
      return {
        ...state,
        handoffs: state.handoffs.filter((handoff) => handoff.handoffId !== event.handoffId),
      };
  }
};

export const leaseForItem = (
  activity: AgentActivitySnapshot,
  itemId: BrowserItemId | null | undefined,
): AgentLease | undefined =>
  itemId == null ? undefined : activity.leases.find((lease) => lease.itemId === itemId);

export const agentCount = (activity: AgentActivitySnapshot) =>
  activity.leases.length + activity.backgroundTabs.length + (activity.stopping?.length ?? 0);

/**
 * Why a Stop is not done yet. The state stays until the browser proves the work ended, so
 * the copy says what ends it now: closing the tab.
 */
export const stoppingCopy = (entry: AgentStoppingTab) => {
  if (entry.tabId === null) return "Its last request hasn't ended yet.";
  switch (entry.reason) {
    case "running-action":
      return "Its last action hasn't ended. You have the tab; closing it ends the action.";
    case "lend-in-progress":
      return "The tab is still being handed over. Closing it ends that.";
    case "host-unresponsive":
      return "The browser hasn't confirmed it stopped, so it may still be acting. Close the tab to end it.";
  }
};

export const anyDriving = (activity: AgentActivitySnapshot) =>
  activity.leases.some((lease) => lease.driving) ||
  activity.backgroundTabs.some((tab) => tab.driving);

/** "L" for Lewis, else the first letter of the agent's name. */
export const badgeInitial = (display: AgentPrincipalDisplay) =>
  (display.environmentInitial ?? display.label).slice(0, 1).toUpperCase() || "A";

export interface ChipCopy {
  readonly status: string;
  readonly primary: {
    readonly label: string;
    readonly action: "takeOver" | "handBack" | "reloadForAgent";
  } | null;
}

export const chipCopy = (lease: AgentLease): ChipCopy => {
  if (lease.state === "human-control")
    return { status: "You're in control", primary: { label: "Hand back", action: "handBack" } };
  if (lease.mode === "read") return { status: `${lease.display.label} is reading`, primary: null };
  if (lease.needsReload === true)
    return {
      status: `${lease.display.label} can't click on this page until it reloads`,
      primary: { label: "Let the agent use this tab", action: "reloadForAgent" },
    };
  return {
    status: `${lease.display.label} is working`,
    primary: { label: "Take over", action: "takeOver" },
  };
};

export const lendRequestCopy = (request: AgentLendRequest, title: string) =>
  `${request.display.label} wants to ${request.mode === "act" ? "use" : "read"} ${title}`;

export type AgentRow =
  | { readonly kind: "lease"; readonly key: string; readonly lease: AgentLease }
  | { readonly kind: "background"; readonly key: string; readonly tab: AgentBackgroundTab };

/** Every lent tab and agent tab, the ones being driven first. */
export const agentRows = (activity: AgentActivitySnapshot): ReadonlyArray<AgentRow> =>
  [
    ...activity.leases.map((lease): AgentRow => ({
      kind: "lease",
      key: `lease:${lease.leaseId}`,
      lease,
    })),
    ...activity.backgroundTabs.map((tab): AgentRow => ({
      kind: "background",
      key: `tab:${tab.threadId}:${tab.tabId}`,
      tab,
    })),
  ].toSorted((left, right) => Number(rowDriving(right)) - Number(rowDriving(left)));

const rowDriving = (row: AgentRow) => (row.kind === "lease" ? row.lease.driving : row.tab.driving);

export const rowDisplay = (row: AgentRow) =>
  row.kind === "lease" ? row.lease.display : row.tab.display;

export const stopAllShortcutLabel = (platform: string) =>
  /mac/i.test(platform) ? ["⌘", "⇧", "⌫"] : ["Ctrl", "Shift", "⌫"];
