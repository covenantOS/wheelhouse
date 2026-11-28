import type { ForkShellContribution } from "../slots";
import "../design/tokens.css";
import "../design/design.css";
import "./runs.css";
import { RunsPanel } from "./RunsPanel";

export const contribution: ForkShellContribution = {
  id: "runs",
  rightDock: RunsPanel,
};

export { type RunDetailResponse } from "./client";
