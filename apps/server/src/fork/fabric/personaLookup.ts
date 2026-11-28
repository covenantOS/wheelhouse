import type { Persona } from "@t3tools/contracts";

import { BUILT_IN_PERSONAS } from "./personas.ts";

type ThreadPersonaLookup = (threadId: string) => Persona | undefined;

let threadLookup: ThreadPersonaLookup = () => undefined;

/** `FabricService` registers which persona a spawned thread runs as. */
export function registerPersonaLookup(lookup: ThreadPersonaLookup): void {
  threadLookup = lookup;
}

export function personaForThread(threadId: string): Persona | undefined {
  return threadLookup(threadId);
}

export function personaById(id: string): Persona | undefined {
  return BUILT_IN_PERSONAS.find((persona) => persona.id === id);
}
