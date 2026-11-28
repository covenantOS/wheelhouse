import { layer as broker } from "./SecretBrokerLive.ts";

/**
 * The secret broker: resolves `cred:` references against saved vault entries and drives fills
 * and `totp:` seeds, checks the exact origin, and fills through a binding to one document, frame
 * and focus. Screenshots and screencast frames of a page holding a filled value are masked in
 * the CDP relay (`frameMaskLive.ts`), and it answers the Two-factor settings area.
 */
export const layer = broker;
