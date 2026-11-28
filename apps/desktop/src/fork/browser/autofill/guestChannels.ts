import type { SLP_AUTOFILL_GUEST_CHANNELS as ContractAutofillChannels } from "@t3tools/contracts";

/**
 * The guest autofill preload's channel names. A sandboxed preload cannot load
 * `@t3tools/contracts` at runtime, so this copy is checked against the contract's table.
 */
export const SLP_AUTOFILL_GUEST_CHANNELS = {
  query: "slp-browser:autofill:query",
  fill: "slp-browser:autofill:fill",
  submitted: "slp-browser:autofill:submitted",
} as const satisfies typeof ContractAutofillChannels;
