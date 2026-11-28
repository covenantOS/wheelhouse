import {
  riskRank,
  type ActionDecision,
  type Persona,
  type PersonaPolicy,
  type RiskClass,
} from "@t3tools/contracts";

import { ALL_TOOLS } from "./personas.ts";

/**
 * Whether a persona's policy wants a person to see this class before it runs. A persona can only
 * be stricter than Will's grants: it never turns an ask or a refusal into an allow.
 */
function policyRequiresAsk(policy: PersonaPolicy, risk: RiskClass): boolean {
  return policy.alwaysAsk.includes(risk) || riskRank(risk) > riskRank(policy.maxRiskWithoutAsking);
}

export interface NarrowInput {
  readonly toolName: string;
  readonly risk: RiskClass;
}

/**
 * Applies a persona on top of the ledger's decision. A tool
 * outside the persona's allowlist is refused; an allow for a class the policy guards becomes an
 * ask. Asks and refusals pass through unchanged, so the result is never looser than `base`.
 */
export function narrowDecision(
  persona: Persona,
  action: NarrowInput,
  base: ActionDecision,
): ActionDecision {
  if (base.verdict === "refuse") return base;
  const listed = persona.tools.includes(ALL_TOOLS) || persona.tools.includes(action.toolName);
  if (!listed) return { verdict: "refuse", reason: "narrowed-by-persona", grantId: null };
  if (base.verdict === "ask") {
    return base.reason === "confirm-customer-message" &&
      policyRequiresAsk(persona.policy, action.risk)
      ? { verdict: "ask", reason: "narrowed-by-persona", grantId: null }
      : base;
  }
  if (policyRequiresAsk(persona.policy, action.risk)) {
    return { verdict: "ask", reason: "narrowed-by-persona", grantId: null };
  }
  return base;
}

/** True when `candidate` never allows anything `parent` would ask about or refuse. */
function policyIsNarrowerOrEqual(parent: PersonaPolicy, candidate: PersonaPolicy): boolean {
  const classes: ReadonlyArray<RiskClass> = [
    "read",
    "navigate",
    "input",
    "submit",
    "people",
    "money",
    "publish",
    "account",
    "destructive",
  ];
  return classes.every(
    (risk) => !policyRequiresAsk(parent, risk) || policyRequiresAsk(candidate, risk),
  );
}

/**
 * A child spawned by a persona runs under that persona's policy at most: a request for a looser
 * persona than the parent's is refused rather than quietly widened.
 */
export function childPolicyAllowed(parent: Persona, child: Persona): boolean {
  if (!policyIsNarrowerOrEqual(parent.policy, child.policy)) return false;
  if (parent.tools.includes(ALL_TOOLS)) return true;
  if (child.tools.includes(ALL_TOOLS)) return false;
  const allowed = new Set(parent.tools);
  return child.tools.every((tool) => allowed.has(tool));
}
