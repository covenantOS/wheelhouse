/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in design.css. */
import type { NativeLaunchEntry } from "@t3tools/contracts";
import { useState, useSyncExternalStore } from "react";

import { Surface } from "../design/primitives/Surface";
import { areaClient } from "../history/areaClient";
import type { ForkSlotProps } from "../slots";
import {
  nativeSnapshot,
  refreshNative,
  saveNativeEntries,
  stopNative,
  subscribeNative,
  takeOverNativeWindow,
} from "./nativeStore";
import "../design/tokens.css";
import "../design/design.css";
import "./native.css";

const ELEVATED_NOTE = "Elevated. Wheelhouse can't drive it.";

const REFUSAL_TEXT: Record<string, string> = {
  "elevated-app": "runs elevated",
  "window-gone": "closed",
  "node-gone": "changed under the agent",
  "input-busy": "was busy with other input",
  "human-active": "had you typing in it",
  "not-allowed": "is not on the launch allowlist",
  "unsupported-platform": "needs Windows",
  stopped: "was stopped",
};

const entryId = (label: string): string =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

export function NativePanel(_props: Partial<ForkSlotProps>) {
  const { windows, leases, entries, lastRefusal } = useSyncExternalStore(
    subscribeNative,
    nativeSnapshot,
    nativeSnapshot,
  );
  const [label, setLabel] = useState("");
  const [path, setPath] = useState("");
  const [open, setOpen] = useState(false);

  const add = async () => {
    const trimmedLabel = label.trim();
    const trimmedPath = path.trim();
    const id = entryId(trimmedLabel);
    if (id === "" || trimmedPath === "") return;
    const entry: NativeLaunchEntry = { id, label: trimmedLabel, path: trimmedPath };
    await saveNativeEntries([...entries.filter((e) => e.id !== id), entry]);
    setLabel("");
    setPath("");
    setOpen(false);
  };

  if (!areaClient.available) return null;

  return (
    <Surface level="well" className="wh-native">
      <div className="wh-native-head">
        <span className="wh-native-title">Native apps</span>
        {leases.size > 0 && (
          <button type="button" className="wh-native-refresh" onClick={() => void stopNative()}>
            Stop
          </button>
        )}
        <button type="button" className="wh-native-refresh" onClick={() => void refreshNative()}>
          Refresh
        </button>
      </div>
      {lastRefusal !== null && (
        <p className="wh-native-empty" role="status">
          Refused: {windows.find((w) => w.ref === lastRefusal.window)?.app ?? "a window"}{" "}
          {REFUSAL_TEXT[lastRefusal.code] ?? lastRefusal.code}.
        </p>
      )}
      {windows.length === 0 ? (
        <p className="wh-native-empty">No windows reported. Open Wheelhouse on the PC.</p>
      ) : (
        <ul className="wh-native-list">
          {windows.slice(0, 8).map((w) => (
            <li key={w.ref} className="wh-native-row">
              <span className={`wh-native-dot${leases.has(w.ref) ? " is-leased" : ""}`} />
              <span className="wh-native-app">{w.app}</span>
              <span className="wh-native-wtitle">{w.title}</span>
              {w.elevated && (
                <span className="wh-native-badge" aria-label={ELEVATED_NOTE}>
                  elevated
                </span>
              )}
              {leases.has(w.ref) && <span className="wh-native-badge is-lease">leased</span>}
              {leases.has(w.ref) && (
                <button
                  type="button"
                  className="wh-native-refresh"
                  onClick={() => void takeOverNativeWindow(w.ref)}
                >
                  Take over
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {windows.some((w) => w.elevated) && <p className="wh-native-empty">{ELEVATED_NOTE}</p>}
      <div className="wh-native-allow">
        <div className="wh-native-allow-head">
          <span className="wh-native-subtitle">Launch allowlist</span>
          <button type="button" className="wh-native-refresh" onClick={() => setOpen((v) => !v)}>
            {open ? "Close" : "Add"}
          </button>
        </div>
        {open && (
          <div className="wh-native-form">
            <input
              className="wh-native-input"
              placeholder="Label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <input
              className="wh-native-input"
              placeholder="Path or exe name"
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <button type="button" className="wh-native-add" onClick={() => void add()}>
              Add entry
            </button>
          </div>
        )}
        <ul className="wh-native-list">
          {entries.map((entry) => (
            <li key={entry.id} className="wh-native-row">
              <span className="wh-native-app">{entry.label}</span>
              <span className="wh-native-wtitle">{entry.path}</span>
              <button
                type="button"
                className="wh-native-remove"
                aria-label={`Remove ${entry.label}`}
                onClick={() => void saveNativeEntries(entries.filter((e) => e.id !== entry.id))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Surface>
  );
}
