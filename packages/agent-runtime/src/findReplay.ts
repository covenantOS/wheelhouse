import type { ReplayScript } from "@t3tools/contracts";
import { normalizeIntent, requiredSlotKeys } from "./intent.ts";

export interface ReplayMatch {
  readonly script: ReplayScript;
  readonly slots: Readonly<Record<string, string>>;
}

export function findReplay(
  scripts: ReadonlyArray<ReplayScript>,
  origin: string,
  intent: string,
  providedSlots: Readonly<Record<string, string>> = {},
): ReplayMatch | null {
  const normalizedOrigin = new URL(origin).origin;
  const normalizedIntent = normalizeIntent(intent);
  const candidates = scripts
    .filter(
      (script) =>
        new URL(script.origin).origin === normalizedOrigin &&
        normalizeIntent(script.intent) === normalizedIntent,
    )
    .toSorted((left, right) => right.version - left.version);
  for (const script of candidates) {
    const required = new Set([
      ...script.slots,
      ...requiredSlotKeys(script.steps.map((step) => step.args)),
    ]);
    if ([...required].some((key) => !Object.hasOwn(providedSlots, key))) continue;
    return { script, slots: { ...providedSlots } };
  }
  return null;
}
