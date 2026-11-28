import type { ForkShellContribution } from "../slots";

import { NativePanel } from "./NativePanel";

/**
 * native Windows app control. The lease ring and its
 * Working/Take over/Stop chip are OS overlays on the PC; Settings > Agents lists windows, marks
 * the leased and elevated ones, and edits the launch allowlist behind `native_launch`. The agent
 * panel stays a chat, so nothing renders there.
 */
export const contribution: ForkShellContribution = { id: "native" };

export { NativePanel };
