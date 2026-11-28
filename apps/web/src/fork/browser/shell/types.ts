import type {
  BrowserItem,
  BrowserItemId,
  BrowserStoreSnapshot,
  BrowserWindowId,
  BrowserWindowState,
  SlpBrowserBridge,
  Space,
} from "@t3tools/contracts";
import type { ReactNode } from "react";

import type { CommandBarProvider } from "../commandBar/providers";
import type { BrowserShellItemSlots } from "./slotsContext";

export interface BrowserShellSlots extends BrowserShellItemSlots {
  readonly agentPanel?: ReactNode;
  /** Top right of the page: the agent chip, handoffs and lend prompts for the shown tab. */
  readonly agentIndicators?: (context: {
    readonly windowId: BrowserWindowId;
    readonly activeItemId: BrowserItemId | null;
    readonly titleFor: (itemId: BrowserItemId) => string;
    readonly reportError: (error: unknown) => void;
  }) => ReactNode;
  /** Beside the panel toggle in the toolbar. */
  readonly toolbar?: ReactNode;
  /** Above favorites in the sidebar: optional apps rail slot. */
  readonly appsRail?: ReactNode;
  /** Above the address bar: mode strips such as the "Allow everything" countdown. */
  readonly statusStrip?: ReactNode;
  /** Right of the agent panel: docked app panes. */
  readonly rightDock?: ReactNode;
  /** Extra command bar sources from wave 2 lanes. */
  readonly commandProviders?: ReadonlyArray<CommandBarProvider>;
}

export interface BrowserShellProps {
  readonly windowId: BrowserWindowId;
  readonly bridge?: SlpBrowserBridge;
  readonly slots?: BrowserShellSlots;
  readonly guestRenderer?: import("../tabHost").BrowserGuestRenderer;
  /** Defaults to the host platform; tests and captures set it to render another platform's title bar. */
  readonly platform?: import("./windowChrome").ShellPlatform;
}

export type ShellPlatformProp = import("./windowChrome").ShellPlatform;

export interface LittleArcShellProps extends BrowserShellProps {}

export interface BrowserShellContextValue {
  readonly bridge: SlpBrowserBridge;
  readonly windowId: BrowserWindowId;
  readonly windowState: BrowserWindowState;
  readonly snapshot: BrowserStoreSnapshot;
  readonly activeSpace: Space;
  readonly activeItem: BrowserItem | null;
  readonly refresh: () => Promise<void>;
  readonly reportError: (error: unknown) => void;
}

export interface ItemDragData {
  readonly itemId: BrowserItemId;
}

export interface LiveFolderMetadata {
  readonly provider: string;
  readonly query: string;
}

export const ITEM_DRAG_MIME = "application/x-slp-browser-item";
export const SLP_BROWSER_ASK_AGENT_EVENT = "slp-browser:ask-agent";

export interface AskAgentEventDetail {
  readonly windowId: BrowserWindowId;
  readonly sourceItemId: BrowserItemId | null;
  readonly text: string;
}

export function itemDisplayTitle(item: BrowserItem): string {
  return item.customTitle || item.title || item.url || "New tab";
}

export function itemById(snapshot: BrowserStoreSnapshot, itemId: BrowserItemId | null) {
  return itemId === null ? null : (snapshot.items.find((item) => item.id === itemId) ?? null);
}

export function windowById(snapshot: BrowserStoreSnapshot, windowId: BrowserWindowId) {
  return snapshot.windows.find((window) => window.id === windowId) ?? null;
}

export function spaceById(snapshot: BrowserStoreSnapshot, spaceId: Space["id"] | null) {
  return spaceId === null ? null : (snapshot.spaces.find((space) => space.id === spaceId) ?? null);
}

export function readLiveFolderMetadata(item: BrowserItem): LiveFolderMetadata | null {
  return item.liveFolder;
}
