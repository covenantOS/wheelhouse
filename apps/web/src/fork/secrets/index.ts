import type { ForkShellContribution } from "../slots";

import { SecretLockStrip } from "./SecretLockStrip";

export { TwoFactorSettings } from "./TwoFactorSettings";

/**
 * Settings > Agents > Two-factor. Exported as `TwoFactorSettings` for the Settings page to mount;
 * adds only the status strip, which appears when a secret-bearing tab cannot be unlocked by its
 * probe and offers the user a one-click unlock.
 */
export const contribution: ForkShellContribution = { id: "secrets", statusStrip: SecretLockStrip };
