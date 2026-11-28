/**
 * The panel's view of the browser store: the window it belongs to, the tab that window shows,
 * and the panel thread it holds.
 *
 * The desktop owns the store; the panel reads it through the bridge and listens for changes.
 */
import type {
  BrowserItem,
  BrowserStoreSnapshot,
  BrowserWindowId,
  BrowserWindowState,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import type { PanelTabContext } from "./panelSend.ts";

/** The bridge the fork exposes to the shell renderer. Absent on web, mobile and stock builds. */
export function readSlpBrowserBridge(): SlpBrowserBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return window.desktopBridge?.slpBrowser;
}

/** The window the panel belongs to. */
export function selectWindowState(
  snapshot: BrowserStoreSnapshot | null,
  windowId: BrowserWindowId,
): BrowserWindowState | null {
  return snapshot?.windows.find((candidate) => candidate.id === windowId) ?? null;
}

/** The tab the window shows, with the live tab id the agent tools need. */
export function selectActiveTab(
  snapshot: BrowserStoreSnapshot | null,
  windowId: BrowserWindowId,
): PanelTabContext | null {
  const windowState = selectWindowState(snapshot, windowId);
  if (windowState === null || windowState.activeItemId === null) return null;
  const item = snapshot?.items.find((candidate) => candidate.id === windowState.activeItemId);
  if (item === undefined) return null;
  const live = snapshot?.live.find((candidate) => candidate.itemId === item.id);
  if (live === undefined || live.tabId === null) return null;
  return {
    itemId: item.id,
    tabId: live.tabId,
    spaceId: item.spaceId,
    title: item.customTitle ?? item.title,
    url: item.url,
    origin: originOf(item.url),
  };
}

/** The favicon the sidebar shows for a tab. */
export function selectActiveTabFavicon(
  snapshot: BrowserStoreSnapshot | null,
  windowId: BrowserWindowId,
): string | null {
  const windowState = selectWindowState(snapshot, windowId);
  if (windowState === null || windowState.activeItemId === null) return null;
  const item: BrowserItem | undefined = snapshot?.items.find(
    (candidate) => candidate.id === windowState.activeItemId,
  );
  return item?.faviconUrl ?? null;
}

/** The origin of a URL, or null when the URL has none. */
function originOf(url: string | null): string | null {
  if (url === null) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The browser store as it stands now, refreshed when the desktop reports a change. The panel
 * reads a snapshot per window, so a reload on every change is cheap enough.
 */
export function useBrowserStoreSnapshot(
  bridge: SlpBrowserBridge | undefined,
): BrowserStoreSnapshot | null {
  const [snapshot, setSnapshot] = useState<BrowserStoreSnapshot | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the store snapshot in state as the desktop reports changes
  useEffect(() => {
    if (bridge === undefined) return;
    let cancelled = false;
    const load = () => {
      void bridge
        .getSnapshot()
        .then((next) => {
          if (!cancelled) setSnapshot(next);
        })
        .catch(() => undefined);
    };
    load();
    const unsubscribe = bridge.onStoreChanged(() => load());
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [bridge]);

  return snapshot;
}
