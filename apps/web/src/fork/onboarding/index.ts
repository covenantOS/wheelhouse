import type { ForkShellContribution } from "../slots";

import "../design/tokens.css";
import "./onboarding.css";

import { ArcImportCard } from "./ArcImportCard";

/** First-run help in the browser window: the Arc import offer above the page. */
export const contribution: ForkShellContribution = {
  id: "onboarding",
  statusStrip: ArcImportCard,
};
