import type { ForkShellContribution } from "../slots";
import { historyCommandProvider } from "./commandProvider";

/**
 * semantic history in the command bar. A result opens in
 * the window that asked, in its active space.
 */
export const contribution: ForkShellContribution = {
  id: "history",
  commandProviders: [historyCommandProvider],
};
