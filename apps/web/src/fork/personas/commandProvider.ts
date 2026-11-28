import type { CommandBarProvider, CommandBarProviderResult } from "../browser/commandBar/providers";
import { askLine, fetchPersonas, matchPersonas, SPEED_LABEL } from "./personaCatalog";
import { setActivePersona } from "./personaStore";

/** "/" in the command bar lists personas; "/seo" narrows them. Enter makes it the active persona. */
const PERSONA_TRIGGER = "/";

export const personaCommandProvider: CommandBarProvider = {
  id: "personas",
  label: "Personas",
  timeoutMs: 400,
  search: async (context) => {
    if (!context.query.startsWith(PERSONA_TRIGGER)) return [];
    const personas = await fetchPersonas(context.signal);
    const matches = matchPersonas(
      personas.filter((persona) => persona.available),
      context.query.slice(PERSONA_TRIGGER.length),
    );
    return matches.map((persona, index): CommandBarProviderResult => ({
      id: `persona-${String(persona.id)}`,
      title: persona.name,
      subtitle: `${persona.description} ${askLine(persona)}.`,
      score: 2 - index / (matches.length + 1),
      badge: SPEED_LABEL[String(persona.speed)] ?? String(persona.speed),
      run: () => setActivePersona(String(persona.id)),
    }));
  },
};
