import type { ForkShellContribution } from "../slots";

import "../design/tokens.css";
import "../design/design.css";
import "./approvals.css";

import { ApprovalsOverlay, ApprovalsStrip } from "./Approvals";

export { ApprovalPreview, ModeStrip } from "./Approvals";
export { ApprovalSettingsSection } from "./ApprovalSettings";
export { DEMO_APPROVAL_REQUESTS, demoBatch } from "./model";

export const contribution: ForkShellContribution = {
  id: "approvals",
  statusStrip: ApprovalsStrip,
  pageOverlay: ApprovalsOverlay,
};
