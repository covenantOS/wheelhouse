/**
 * A page can print a secret of its own: a token in a table cell, a key in a form label. Every
 * `page_map` and `space_read` result goes through the shared redactors before a model sees it, so
 * the page's text cannot carry a live credential into a transcript.
 */
import type { PageMap, SpaceReadResult } from "@t3tools/contracts";

import { redactSensitiveJson, sharedSecretRegistry } from "../secrets/index.ts";

export const redactPageMap = (map: PageMap): PageMap =>
  redactSensitiveJson(map, sharedSecretRegistry);

export const redactSpaceRead = (result: SpaceReadResult): SpaceReadResult =>
  redactSensitiveJson(result, sharedSecretRegistry);
