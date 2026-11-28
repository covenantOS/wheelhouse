/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in siteTools.css. */
import { FlaskConical, ListChecks, Loader2, X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import type { SiteEndpoint } from "@t3tools/contracts";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { useBrowserSnapshot } from "../history/useBrowserSnapshot";
import { areaClient } from "../history/areaClient";
import type { ForkItemSlotProps } from "../slots";
import { SiteReview } from "./SiteReview";

import "./siteTools.css";

const EMPTY_ENDPOINTS: ReadonlyArray<SiteEndpoint> = [];

/**
 * The learned endpoint lists live outside React: one `endpointsChanged` subscription refreshes
 * them and fans out to every mounted chip through `useSyncExternalStore`.
 */
const endpointsCache = new Map<string, ReadonlyArray<SiteEndpoint>>();
const listeners = new Set<() => void>();
const subscriptions = new Map<string, (onChange: () => void) => () => void>();
let eventsWired = false;

const refreshOrigin = async (origin: string) => {
  const endpoints = await areaClient.invoke<ReadonlyArray<SiteEndpoint>>("siteTools", "list", {
    origin,
  });
  if (endpoints === null) return;
  endpointsCache.set(origin, endpoints);
  for (const listener of listeners) listener();
};

const subscribeFor = (origin: string) => {
  let subscribe = subscriptions.get(origin);
  if (subscribe === undefined) {
    subscribe = (onChange) => {
      if (!eventsWired && areaClient.available) {
        eventsWired = true;
        areaClient.on("siteTools", "endpointsChanged", (payload) => {
          const changed = (payload as { origin?: string }).origin;
          if (changed !== undefined) void refreshOrigin(changed);
        });
      }
      listeners.add(onChange);
      void refreshOrigin(origin);
      return () => {
        listeners.delete(onChange);
      };
    };
    subscriptions.set(origin, subscribe);
  }
  return subscribe;
};

/**
 * "Teach this site" (ARCHITECTURE-W2 2.4.2): a corner chip on the page that flips the origin's
 * capture on and shows the endpoints it has learned so far. The taught state comes from
 * `siteTools.status`, so it survives a remount; the endpoint list is the source of truth below it.
 */
export function SiteToolsChip({ windowId, itemId }: ForkItemSlotProps) {
  const snapshot = useBrowserSnapshot(windowId);
  const item = snapshot?.items.find((entry) => entry.id === itemId) ?? null;
  const live = snapshot?.live.find((entry) => entry.itemId === itemId) ?? null;
  const origin =
    item?.url != null && item.url.startsWith("http") && URL.canParse(item.url)
      ? new URL(item.url).origin
      : null;
  const tabId = live?.tabId ?? null;
  if (origin === null || !areaClient.available) return null;
  return <SiteToolsChipBody key={origin} origin={origin} tabId={tabId} />;
}

function SiteToolsChipBody({
  origin,
  tabId,
}: {
  readonly origin: string;
  readonly tabId: string | null;
}) {
  const endpoints = useSyncExternalStore(
    subscribeFor(origin),
    () => endpointsCache.get(origin) ?? EMPTY_ENDPOINTS,
  );
  const [teaching, setTeaching] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the taught state lives in the main process, not in props.
  useEffect(() => {
    let live = true;
    void areaClient.invoke<{ taught: boolean }>("siteTools", "status", { origin }).then((state) => {
      if (live && state !== null) setTeaching(state.taught);
    });
    return () => {
      live = false;
    };
  }, [origin]);

  const teach = async (enabled: boolean) => {
    if (tabId === null) return;
    setBusy(true);
    await areaClient.invoke("siteTools", "teach", { tabId, enabled });
    setBusy(false);
    setTeaching(enabled);
    void refreshOrigin(origin);
  };

  if (reviewing)
    return (
      <SiteReview
        origin={origin}
        onClose={() => {
          setReviewing(false);
          void refreshOrigin(origin);
        }}
      />
    );

  if (teaching !== true && endpoints.length === 0) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="whs-chip wh-surface"
              disabled={busy || tabId === null}
              onClick={() => void teach(true)}
            >
              {busy ? <Loader2 size={13} className="whs-spin" /> : <FlaskConical size={13} />}
              Teach this site
            </button>
          }
        />
        <TooltipPopup>Learn this site's own API calls into agent tools.</TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <div className={`whs-card wh-surface wh-surface--sheet${open ? " is-open" : ""}`}>
      <button type="button" className="whs-card-head" onClick={() => setOpen(!open)}>
        <FlaskConical size={13} />
        <span className="whs-title">
          {endpoints.length === 0
            ? "Learning this site"
            : `${endpoints.length} site ${endpoints.length === 1 ? "tool" : "tools"}`}
        </span>
      </button>
      {open ? (
        <div className="whs-card-body">
          {endpoints.length === 0 ? (
            <p className="whs-empty">Use the app: its own API calls become tools.</p>
          ) : (
            <ul className="whs-endpoints">
              {endpoints.slice(0, 8).map((endpoint) => (
                <li key={endpoint.id} className={`whs-endpoint is-${endpoint.risk}`}>
                  <code>{endpoint.name}</code>
                  <span className="whs-method">{endpoint.method}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="whs-actions">
            {endpoints.length > 0 ? (
              <button type="button" className="whs-stop" onClick={() => setReviewing(true)}>
                <ListChecks size={12} /> Review
              </button>
            ) : null}
            <button
              type="button"
              className="whs-stop"
              disabled={busy}
              onClick={() => void teach(false)}
            >
              <X size={12} /> Stop learning
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
