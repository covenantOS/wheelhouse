import type { ForkShellContribution } from "../slots";

import { DownloadToasts } from "./DownloadToast";

/**
 * the toast after a download, with Move.
 */
export const contribution: ForkShellContribution = {
  id: "files",
  pageOverlay: DownloadToasts,
};
