/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in design.css. */
import type { Boost, BrowserWindowId, SlpBrowserBridge } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { Surface } from "../design/primitives/Surface";
import { areaClient } from "../history/areaClient";
import { activeOrigin, useBrowserSnapshot } from "../history/useBrowserSnapshot";
import "./boosts.css";

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

/**
 * Boosts in the site menu: the boosts written for the site this
 * window is showing, each with a switch. A boost an agent wrote is marked, and the switch is per
 * site, so turning one off here leaves every other site alone.
 */
export function BoostsPanel({
  windowId,
  bridge,
}: {
  readonly windowId: BrowserWindowId;
  readonly bridge?: SlpBrowserBridge;
}) {
  const snapshot = useBrowserSnapshot(windowId, bridge);
  const origin = activeOrigin(snapshot, windowId);
  const [boosts, setBoosts] = useState<ReadonlyArray<Boost>>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async (target: string) => {
    const next = await areaClient.invoke<ReadonlyArray<Boost>>("boosts", "list", {
      origin: target,
    });
    setBoosts(next ?? []);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lists the boosts for the origin the window is showing.
  useEffect(() => {
    if (origin === null) {
      // oxlint-disable-next-line react/set-state-in-effect -- no origin means no boosts to show.
      setBoosts([]);
      return;
    }
    void load(origin);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- load is recreated each render and only the origin matters.
  }, [origin]);

  if (origin === null || boosts.length === 0) return null;

  const toggle = async (boost: Boost) => {
    setBusy(boost.id);
    setBoosts((current) =>
      current.map((entry) =>
        entry.id === boost.id ? { ...entry, enabled: !entry.enabled } : entry,
      ),
    );
    await areaClient.invoke("boosts", "setEnabled", { id: boost.id, enabled: !boost.enabled });
    setBusy(null);
  };

  return (
    <Surface level="popover" className="wh-boosts">
      <div className="wh-boosts-head">
        <span className="wh-boosts-title">Boosts</span>
        <span className="wh-serial wh-boosts-host">{hostOf(origin)}</span>
      </div>
      <ul className="wh-boosts-list">
        {boosts.map((boost) => (
          <li key={boost.id} className="wh-boosts-row">
            <button
              type="button"
              role="switch"
              aria-checked={boost.enabled}
              aria-label={boost.name}
              disabled={busy === boost.id}
              className={`wh-boosts-switch${boost.enabled ? " is-on" : ""}`}
              onClick={() => void toggle(boost)}
            >
              <span className="wh-boosts-knob" />
            </button>
            <span className="wh-boosts-name">{boost.name}</span>
            {boost.author === "agent" ? <span className="wh-boosts-tag">agent</span> : null}
          </li>
        ))}
      </ul>
    </Surface>
  );
}
