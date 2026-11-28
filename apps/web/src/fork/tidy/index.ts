import type { ForkShellContribution } from "../slots";
import { TidySheet } from "./TidySheet";

/**
 * smart tidy review. The sheet lists the proposal's
 * changes, each removable, and applies the rest as one batch that undoes as one batch.
 */
export const contribution: ForkShellContribution = {
  id: "tidy",
  rightDock: TidySheet,
};
