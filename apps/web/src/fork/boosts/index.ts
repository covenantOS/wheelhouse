import type { ForkShellContribution } from "../slots";
import { BoostsPanel } from "./BoostsPanel";

/**
 * Boosts in the site menu. The panel lists the boosts
 * written for the site this window shows, each with a per-site switch.
 */
export const contribution: ForkShellContribution = {
  id: "boosts",
  panelTop: BoostsPanel,
};
