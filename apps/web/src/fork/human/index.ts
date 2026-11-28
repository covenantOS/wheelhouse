import type { ForkShellContribution } from "../slots";

import "../design/tokens.css";
import "../design/design.css";
import "./human.css";

import { HumanOverlay } from "./HumanInbox";

export { HumanPreview } from "./HumanInbox";
export { DEMO_ASKS } from "./model";

/**
 * the human-input inbox. It sits over the page card so the
 * tab underneath stays visible while an agent waits.
 */
export const contribution: ForkShellContribution = {
  id: "human",
  pageOverlay: HumanOverlay,
};
