import type { MissionWorker } from "@t3tools/contracts";

const FAMILY_HUES: ReadonlyArray<readonly [RegExp, number]> = [
  [/sonnet/i, 352],
  [/haiku/i, 300],
  [/claude|opus/i, 278],
  [/codex|gpt/i, 158],
  [/kimi/i, 62],
  [/deepseek/i, 240],
  [/minimax/i, 322],
  [/devin|swe/i, 196],
  [/assistant|bot/i, 268],
  [/\bpi\b/i, 28],
];

function hashHue(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 360;
}

function identityHue(worker: Pick<MissionWorker, "label" | "model">): number {
  const text = `${worker.label} ${worker.model ?? ""}`;
  return FAMILY_HUES.find(([pattern]) => pattern.test(text))?.[1] ?? hashHue(worker.label);
}

/** One fixed identity color per agent family, at a lightness that reads on paper and carbon. */
export function identityColor(worker: Pick<MissionWorker, "label" | "model">): string {
  return `oklch(0.68 0.14 ${identityHue(worker)})`;
}
