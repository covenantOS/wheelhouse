import type { ForkShellContribution } from "../slots";

import { SiteToolsChip } from "./SiteChip";

/**
 * Teach this site and endpoint review (2.4.2).
 */
export const contribution: ForkShellContribution = {
  id: "siteTools",
  pageOverlay: SiteToolsChip,
};
