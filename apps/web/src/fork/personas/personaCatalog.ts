import {
  FABRIC_HTTP_PREFIX,
  type PersonaId,
  type RiskClass,
  type SpeedMode,
} from "@t3tools/contracts";

import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

export interface PersonaView {
  readonly id: PersonaId | string;
  readonly name: string;
  readonly description: string;
  readonly available: boolean;
  readonly tools: ReadonlyArray<string>;
  readonly speed: SpeedMode | string;
  readonly maxRiskWithoutAsking: RiskClass | string;
  readonly alwaysAsk: ReadonlyArray<RiskClass | string>;
}

const FALLBACK_ASK: ReadonlyArray<string> = [
  "money",
  "people",
  "publish",
  "account",
  "destructive",
];

/** Shown while the server is out of reach; the server's list (`GET .../fabric/personas`) wins. */
export const FALLBACK_PERSONAS: ReadonlyArray<PersonaView> = [
  {
    id: "default",
    name: "Wheelhouse agent",
    description: "Every tool, your approvals as they are.",
    available: true,
    tools: ["*"],
    speed: "normal",
    maxRiskWithoutAsking: "destructive",
    alwaysAsk: [],
  },
  {
    id: "seo-auditor",
    name: "SEO auditor",
    description: "Audits a site or page. Reads, inspects and reports; never sends or publishes.",
    available: true,
    tools: [],
    speed: "quick",
    maxRiskWithoutAsking: "input",
    alwaysAsk: FALLBACK_ASK,
  },
  {
    id: "bookkeeper",
    name: "Bookkeeper",
    description:
      "Invoices, bills and reconciliation. Money always asks; native QuickBooks allowed.",
    available: true,
    tools: [],
    speed: "careful",
    maxRiskWithoutAsking: "submit",
    alwaysAsk: ["money", "people", "publish", "account", "destructive"],
  },
  {
    id: "outreach-drafter",
    name: "Outreach drafter",
    description: "Researches a person, writes the message, never sends it. People always asks.",
    available: true,
    tools: [],
    speed: "normal",
    maxRiskWithoutAsking: "input",
    alwaysAsk: FALLBACK_ASK,
  },
  {
    id: "researcher",
    name: "Researcher",
    description: "Read only. Reads pages, files and Keystone, cites sources, changes nothing.",
    available: true,
    tools: [],
    speed: "lightning",
    maxRiskWithoutAsking: "navigate",
    alwaysAsk: ["input", "submit", "people", "money", "publish", "account", "destructive"],
  },
  {
    id: "site-fixer",
    name: "Site fixer",
    description: "Page-to-PR: turns a recorded fix session into a branch and a pull request.",
    available: true,
    tools: [],
    speed: "normal",
    maxRiskWithoutAsking: "submit",
    alwaysAsk: ["people", "money", "publish", "account", "destructive"],
  },
];

const isPersonaView = (value: unknown): value is PersonaView => {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.name === "string" &&
    typeof record.description === "string" &&
    typeof record.available === "boolean" &&
    Array.isArray(record.alwaysAsk)
  );
};

export async function fetchPersonas(signal?: AbortSignal): Promise<ReadonlyArray<PersonaView>> {
  try {
    const bearer = await readDesktopPrimaryBearerToken();
    const init: RequestInit = bearer
      ? { credentials: "omit", headers: { authorization: `Bearer ${bearer}` } }
      : { credentials: "include" };
    const response = await fetch(
      resolvePrimaryEnvironmentHttpUrl(`${FABRIC_HTTP_PREFIX}/personas`),
      {
        ...init,
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (!response.ok) return FALLBACK_PERSONAS;
    const body: unknown = await response.json();
    const list = Array.isArray(body) ? body.filter(isPersonaView) : [];
    return list.length > 0 ? list : FALLBACK_PERSONAS;
  } catch {
    return FALLBACK_PERSONAS;
  }
}

/** Matches the text after "/" against name, id and description; blank text lists everyone. */
export function matchPersonas(
  personas: ReadonlyArray<PersonaView>,
  query: string,
): ReadonlyArray<PersonaView> {
  const text = query.trim().toLowerCase();
  if (text === "") return personas;
  const terms = text.split(/\s+/u);
  const scored = personas
    .map((persona) => {
      const name = persona.name.toLowerCase();
      const id = String(persona.id).toLowerCase();
      const description = persona.description.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (name.startsWith(term) || id.startsWith(term)) score += 4;
        else if (name.includes(term) || id.includes(term)) score += 2;
        else if (description.includes(term)) score += 1;
        else return { persona, score: -1 };
      }
      return { persona, score };
    })
    .filter((entry) => entry.score > 0)
    .toSorted((left, right) => right.score - left.score);
  return scored.map((entry) => entry.persona);
}

export const SPEED_LABEL: Readonly<Record<string, string>> = {
  lightning: "Lightning",
  quick: "Quick",
  normal: "Normal",
  careful: "Careful",
  step: "Step",
};

export const askLine = (persona: PersonaView): string =>
  persona.alwaysAsk.length === 0
    ? "Follows your approvals"
    : `Always asks: ${persona.alwaysAsk.join(", ")}`;

export interface PersonaPrelude {
  readonly persona: string;
  readonly hash: string;
  readonly text: string;
}

/** The persona's frozen prelude from the server, or null while the server has not registered its tools. */
export async function fetchPersonaPrelude(
  persona: string,
  signal?: AbortSignal,
): Promise<PersonaPrelude | null> {
  try {
    const bearer = await readDesktopPrimaryBearerToken();
    const init: RequestInit = bearer
      ? { credentials: "omit", headers: { authorization: `Bearer ${bearer}` } }
      : { credentials: "include" };
    const response = await fetch(
      resolvePrimaryEnvironmentHttpUrl(
        `${FABRIC_HTTP_PREFIX}/prelude?persona=${encodeURIComponent(persona)}`,
      ),
      { ...init, ...(signal === undefined ? {} : { signal }) },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<PersonaPrelude>;
    return typeof body.text === "string" && typeof body.hash === "string"
      ? { persona, hash: body.hash, text: body.text }
      : null;
  } catch {
    return null;
  }
}

/** Fixed text after the prelude; the server's spawned children use the same marker. */
export const PERSONA_SECTION_MARKER = "\n---\nYour task\n\n";

/** A panel thread's first message: the persona's prelude, the marker, then what the user wrote. */
export const composePersonaMessage = (prelude: PersonaPrelude, message: string): string =>
  `${prelude.text}${PERSONA_SECTION_MARKER}${message.trim()}\n`;
