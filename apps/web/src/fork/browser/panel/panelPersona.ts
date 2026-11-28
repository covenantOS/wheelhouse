import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import {
  composePersonaMessage,
  fetchPersonaPrelude,
  type PersonaPrelude,
} from "../../personas/personaCatalog";
import { DEFAULT_PERSONA, getActivePersona } from "../../personas/personaStore";

const armedByThread = new Map<string, PersonaPrelude>();

/** The next message sent in this panel thread opens with the persona's prelude. */
function armPanelPersona(threadRef: ScopedThreadRef, prelude: PersonaPrelude): void {
  armedByThread.set(scopedThreadKey(threadRef), prelude);
}

/**
 * Fetches the active persona's prelude for a new panel thread and arms it. The default persona
 * keeps today's plain first message; a prelude the server cannot build yet (503) arms nothing.
 */
export async function armActivePersonaForThread(
  threadRef: ScopedThreadRef,
  persona: string = getActivePersona(),
  fetchPrelude: typeof fetchPersonaPrelude = fetchPersonaPrelude,
): Promise<boolean> {
  if (persona === DEFAULT_PERSONA) return false;
  const prelude = await fetchPrelude(persona);
  if (prelude === null) return false;
  armPanelPersona(threadRef, prelude);
  return true;
}

/**
 * The composer's outgoing text for a panel thread: the first message of a thread started under a
 * persona carries the persona's prelude in the server's child layout, so it shares that persona's
 * warm cache. Every later message, and every thread started without a persona, passes through.
 */
export function composePanelMessage(threadRef: ScopedThreadRef, text: string): string {
  const key = scopedThreadKey(threadRef);
  const prelude = armedByThread.get(key);
  if (prelude === undefined) return text;
  armedByThread.delete(key);
  return composePersonaMessage(prelude, text);
}
