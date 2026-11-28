/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in design.css. */
import type {
  BrowserItemId,
  BrowserWindowId,
  SlpBrowserBridge,
  TidyApplyResult,
  TidyChange,
  TidyProposal,
  TidyUndoEntry,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { Surface } from "../design/primitives/Surface";
import { areaClient } from "../history/areaClient";
import { useBrowserSnapshot } from "../history/useBrowserSnapshot";
import "./tidy.css";

const describe = (change: TidyChange): string => {
  switch (change._tag) {
    case "Rename":
      return `Rename to “${change.title}”`;
    case "Group":
      return `Group ${String(change.itemIds.length)} tabs into “${change.folderTitle}”`;
    case "Archive":
      return `Archive ${String(change.itemIds.length)} ${
        change.itemIds.length === 1 ? "tab" : "tabs"
      }`;
  }
};

const names = (
  change: TidyChange,
  titles: ReadonlyMap<BrowserItemId, string>,
): ReadonlyArray<string> => {
  switch (change._tag) {
    case "Rename":
      return [titles.get(change.itemId) ?? "Untitled"];
    case "Group":
    case "Archive":
      return change.itemIds.map((id) => titles.get(id) ?? "Untitled");
  }
};

/**
 * Smart tidy review: the proposal arrives as a list of changes, each
 * one removable before it is applied. Applying is one batch, and the undo puts every touched tab
 * back where it was.
 */
export function TidySheet({
  windowId,
  bridge,
}: {
  readonly windowId: BrowserWindowId;
  readonly bridge?: SlpBrowserBridge;
}) {
  const snapshot = useBrowserSnapshot(windowId, bridge);
  const [proposal, setProposal] = useState<TidyProposal | null>(null);
  const [dropped, setDropped] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState(false);
  const [undo, setUndo] = useState<ReadonlyArray<TidyUndoEntry> | null>(null);

  const titles = new Map<BrowserItemId, string>(
    (snapshot?.items ?? []).map((item) => [item.id, item.customTitle ?? item.title]),
  );

  const propose = async () => {
    setBusy(true);
    const next = await areaClient.invoke<TidyProposal>("tidy", "propose");
    setProposal(next);
    setDropped(new Set());
    setApplied(false);
    setUndo(null);
    setBusy(false);
  };

  const ready = snapshot !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the tidy area for a proposal once the store snapshot has loaded.
  useEffect(() => {
    if (!ready) return;
    // oxlint-disable-next-line react/set-state-in-effect -- the proposal comes from the main process, not from props.
    void propose();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- propose is recreated each render and only the ready edge matters.
  }, [ready]);

  if (proposal === null || proposal.changes.length === 0) return null;

  const kept = proposal.changes.filter((_, index) => !dropped.has(index));

  const apply = async () => {
    setBusy(true);
    const result = await areaClient.invoke<TidyApplyResult>("tidy", "apply", {
      ...proposal,
      changes: kept,
    });
    setUndo(result?.undo ?? null);
    setApplied(true);
    setBusy(false);
  };

  const undoBatch = async () => {
    if (undo === null) return;
    setBusy(true);
    await areaClient.invoke("tidy", "undo", undo);
    setUndo(null);
    setApplied(false);
    setBusy(false);
  };

  return (
    <Surface level="sheet" className="wh-tidy">
      <header className="wh-tidy-head">
        <h2 className="wh-tidy-title">Tidy up</h2>
        <span className="wh-serial wh-tidy-count">
          {String(kept.length)} of {String(proposal.changes.length)}
        </span>
      </header>
      <ul className="wh-tidy-list">
        {proposal.changes.map((change, index) => {
          const isDropped = dropped.has(index);
          return (
            <li
              key={`${change._tag}-${String(index)}`}
              className={`wh-tidy-row${isDropped ? " is-dropped" : ""}`}
            >
              <div className="wh-tidy-body">
                <span className="wh-tidy-action">{describe(change)}</span>
                <span className="wh-tidy-detail">{names(change, titles).join(" · ")}</span>
              </div>
              <button
                type="button"
                className="wh-tidy-drop"
                aria-pressed={isDropped}
                onClick={() =>
                  setDropped((current) => {
                    const next = new Set(current);
                    if (next.has(index)) next.delete(index);
                    else next.add(index);
                    return next;
                  })
                }
              >
                {isDropped ? "Keep" : "Skip"}
              </button>
            </li>
          );
        })}
      </ul>
      <footer className="wh-tidy-foot">
        {applied && undo !== null ? (
          <button
            type="button"
            className="wh-tidy-drop"
            disabled={busy}
            onClick={() => void undoBatch()}
          >
            Undo
          </button>
        ) : null}
        <button
          type="button"
          className="wh-tidy-apply"
          disabled={busy || kept.length === 0 || applied}
          onClick={() => void apply()}
        >
          {applied ? "Applied" : `Apply ${String(kept.length)}`}
        </button>
      </footer>
    </Surface>
  );
}
