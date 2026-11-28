import type { ForkShellContribution } from "../slots";

import { AdoptStrip } from "./AdoptStrip";

export { AdoptSettings } from "./AdoptSettings";

/**
 * Bring over T3 Code's setup. The strip runs the one-time adoption when
 * the first browser window opens and then shows what came over; `AdoptSettings` is the Settings >
 * Wheelhouse section ("Bring over my T3 Code setup") for the SlpBrowserSettingsSections mount.
 */
export const contribution: ForkShellContribution = { id: "adopt", statusStrip: AdoptStrip };
