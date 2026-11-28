/* oxlint-disable shadcn/no-unknown-classes -- Little Arc chrome is defined in browserShell.css. */
import type { BrowserStoreSnapshot, SpaceId } from "@t3tools/contracts";
import { ExternalLink, Globe2, X } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { TabHost, TabSurface } from "../tabHost";

import { applyBrowserStoreEvent } from "./store";
import { detectShellPlatform, LITTLE_CHROME_TOKENS, useWindowChrome } from "./windowChrome";
import { itemById, windowById, type LittleArcShellProps } from "./types";

export function LittleArcShell(props: LittleArcShellProps) {
  const bridge =
    props.bridge ?? (typeof window === "undefined" ? undefined : window.desktopBridge?.slpBrowser);
  const { windowId, guestRenderer } = props;
  const [snapshot, setSnapshot] = useState<BrowserStoreSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const snapshotRef = useRef(snapshot);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const platform = props.platform ?? detectShellPlatform(navigator.platform);
  const chromeAttributes = useWindowChrome({
    bridge,
    windowId,
    platform,
    rootRef: shellRef,
    tokens: LITTLE_CHROME_TOKENS,
    ready: snapshot !== null,
    colorKey: null,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the bridge listener on the latest committed Little window snapshot
  useLayoutEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);
  const refresh = useEffectEvent(async () => {
    if (!bridge) return;
    try {
      const next = await bridge.getSnapshot();
      snapshotRef.current = next;
      setSnapshot(next);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the Little window's item and live guest in the desktop store
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- The desktop snapshot arrives asynchronously and replaces the loading state.
    void refresh();
    if (!bridge) return;
    return bridge.onStoreChanged((event) => {
      const current = snapshotRef.current;
      if (current && event.revision !== current.revision + 1) {
        void refresh();
        return;
      }
      setSnapshot((previous) => {
        const next = previous ? applyBrowserStoreEvent(previous, event) : previous;
        snapshotRef.current = next;
        return next;
      });
    });
  }, [bridge]);

  if (!bridge)
    return (
      <div className="slp-bridge-message">
        <strong>Little Arc</strong>
        <p>Open this window in the desktop app.</p>
      </div>
    );
  if (!snapshot) return <div className="slp-little-loading" aria-label="Loading Little Arc" />;
  const little = windowById(snapshot, windowId);
  const item = itemById(snapshot, little?.activeItemId ?? null);
  const live = snapshot.live.find(
    (state) => state.itemId === item?.id && state.windowId === windowId,
  );
  const guests =
    item && live?.tabId && little?.activeSpaceId
      ? [
          {
            itemId: item.id,
            tabId: live.tabId,
            initialUrl: item.url,
            profileId:
              snapshot.spaces.find((space) => space.id === little.activeSpaceId)?.profileId ??
              "default",
          },
        ]
      : [];

  return (
    <div ref={shellRef} className="slp-little-shell" {...chromeAttributes}>
      <TabHost
        windowId={windowId}
        guests={guests}
        {...(guestRenderer ? { renderGuest: guestRenderer } : {})}
      >
        <header className="slp-little-chrome">
          <div className="slp-little-url">
            <Globe2 aria-hidden="true" />
            <span>{item?.url ?? "Little Arc"}</span>
          </div>
          <label className="slp-open-in-space">
            <ExternalLink aria-hidden="true" />
            <span className="sr-only">Open in space</span>
            <select
              aria-label="Open in space"
              value=""
              onChange={(event) => {
                const spaceId = event.target.value as SpaceId;
                if (!spaceId) return;
                void bridge
                  .moveLittleToSpace({ littleWindowId: windowId, spaceId })
                  .catch((cause) =>
                    setError(cause instanceof Error ? cause.message : String(cause)),
                  );
              }}
            >
              <option value="" disabled>
                Open in space
              </option>
              {snapshot.spaces
                .toSorted((a, b) => a.position - b.position)
                .map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                  </option>
                ))}
            </select>
          </label>
          {platform === "win32" ? null : (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close Little Arc"
              onClick={() =>
                void bridge
                  .closeWindow({ windowId })
                  .catch((cause) =>
                    setError(cause instanceof Error ? cause.message : String(cause)),
                  )
              }
            >
              <X />
            </Button>
          )}
        </header>
        <main className="slp-little-content">
          {item ? (
            <TabSurface itemId={item.id} visible className="slp-main-surface" />
          ) : (
            <div className="slp-empty-content">
              <p>No tab is open.</p>
            </div>
          )}
        </main>
      </TabHost>
      {error ? (
        <div className="slp-error-toast" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      ) : null}
    </div>
  );
}
