import type { BrowserStoreSnapshot, BrowserWindowId, SlpBrowserBridge } from "@t3tools/contracts";
import { useEffect, useState } from "react";

/**
 * The store snapshot for one window, refreshed on every committed change. A lane's panel reads it
 * instead of keeping its own copy of the browser's state.
 */
export const useBrowserSnapshot = (
  windowId: BrowserWindowId,
  injected?: SlpBrowserBridge,
): BrowserStoreSnapshot | null => {
  const [snapshot, setSnapshot] = useState<BrowserStoreSnapshot | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the store snapshot in step with the bridge's change events while mounted.
  useEffect(() => {
    const bridge = injected ?? window.desktopBridge?.slpBrowser;
    if (bridge === undefined) return;
    let live = true;
    const load = () => {
      void bridge.getSnapshot().then(
        (next) => {
          if (live) setSnapshot(next);
        },
        () => undefined,
      );
    };
    load();
    const unsubscribe = bridge.onStoreChanged(load);
    return () => {
      live = false;
      unsubscribe();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the bridge is per window, so a new window must resubscribe.
  }, [windowId, injected]);
  return snapshot;
};

/** The origin of the tab this window is showing, or null when it shows nothing. */
export const activeOrigin = (
  snapshot: BrowserStoreSnapshot | null,
  windowId: BrowserWindowId,
): string | null => {
  if (snapshot === null) return null;
  const window = snapshot.windows.find((candidate) => candidate.id === windowId);
  const itemId = window?.activeItemId ?? null;
  if (itemId === null) return null;
  const item = snapshot.items.find((candidate) => candidate.id === itemId);
  if (item?.url === undefined || item.url === null) return null;
  try {
    return new URL(item.url).origin;
  } catch {
    return null;
  }
};
