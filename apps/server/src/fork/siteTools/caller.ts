/**
 * The site tools and the browsers tools resolve a caller the same way; the one implementation
 * lives in `browser/toolkit/caller.ts`, and this re-export keeps the existing import sites.
 */
export { resolveCaller } from "../browser/toolkit/caller.ts";
