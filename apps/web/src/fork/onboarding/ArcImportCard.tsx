/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in onboarding.css and design.css. */
import { useState } from "react";

import { readSlpBrowserBridge } from "../browser/panel/panelBridge";
import { ImportWizard } from "../browser/import/ImportWizard";
import type { ForkSlotProps } from "../slots";

const DISMISSED_KEY = "wheelhouse.firstRun.arcImport";

const readDismissed = (): boolean => {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === "done";
  } catch {
    return false;
  }
};

const rememberDismissed = (): void => {
  try {
    window.localStorage.setItem(DISMISSED_KEY, "done");
  } catch {
    return;
  }
};

/**
 * First launch: one line above the page offering the Arc import that also lives in Settings >
 * Browser. "Not now" and a finished import both put it away for good.
 */
export function ArcImportCard(_props: ForkSlotProps) {
  const bridge = readSlpBrowserBridge();
  const [dismissed, setDismissed] = useState(readDismissed);
  const [importing, setImporting] = useState(false);
  if (bridge === undefined || dismissed) return null;
  const close = () => {
    rememberDismissed();
    setDismissed(true);
  };
  if (importing) {
    return (
      <div className="wh wh-firstrun-sheet" role="dialog" aria-label="Import from Arc">
        <ImportWizard bridge={bridge} onDone={close} />
      </div>
    );
  }
  return (
    <div className="wh wh-firstrun-card" role="region" aria-label="Import from Arc">
      <strong>Coming from Arc?</strong>
      <span>Bring your spaces, pinned tabs, favorites and passwords.</span>
      <button type="button" className="wh-firstrun-primary" onClick={() => setImporting(true)}>
        Import from Arc
      </button>
      <button type="button" className="wh-firstrun-quiet" onClick={close}>
        Not now
      </button>
    </div>
  );
}
