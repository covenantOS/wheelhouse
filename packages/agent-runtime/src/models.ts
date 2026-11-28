import * as DateTime from "effect/DateTime";

import type { ModelChoice, ModelRouteRequest, ModelStepKind } from "@t3tools/contracts";
import { ProviderInstanceId } from "@t3tools/contracts";

const PI = ProviderInstanceId.make("pi");
const CLAUDE = ProviderInstanceId.make("claudeAgent");
export const DEEPSEEK = "morph/morph-dsv41flash-1017";
export const KIMI = "morph/morph-kimik31";
export const CLAUDE_VISION = "claude-haiku-5-5";
export const DEEPSEEK_UNCACHED_PER_MINUTE = 400_000;
export const KIMI_UNCACHED_PER_MINUTE = 24_290;
export const KIMI_OUTPUT_PER_MINUTE = 6_162;
export const CACHE_BLOCK_TOKENS = 512;

export const DEEPSEEK_CHOICE: ModelChoice = {
  _tag: "Model",
  providerInstanceId: PI,
  model: DEEPSEEK,
};
export const KIMI_CHOICE: ModelChoice = { _tag: "Model", providerInstanceId: PI, model: KIMI };
export const NO_MODEL: ModelChoice = { _tag: "NoModel" };

export const cacheCeilingHitRate = (prefixTokens: number, newTokens: number): number => {
  const cached = prefixTokens - (prefixTokens % CACHE_BLOCK_TOKENS);
  const total = prefixTokens + newTokens;
  return total === 0 ? 0 : Math.min(cached, total) / total;
};

export function routeStep(
  request: ModelRouteRequest,
  pins: Partial<Record<ModelStepKind, ModelChoice>> = {},
): ModelChoice {
  const pinned = request.personaId ? pins[request.kind] : undefined;
  if (pinned) return pinned;
  if (request.kind === "replay") return NO_MODEL;
  if (
    request.kind === "plan" ||
    request.kind === "recover" ||
    request.kind === "draft" ||
    request.kind === "judge"
  ) {
    return KIMI_CHOICE;
  }
  if (request.kind === "vision") {
    return request.callerHasVision
      ? NO_MODEL
      : { _tag: "Model", providerInstanceId: CLAUDE, model: CLAUDE_VISION };
  }
  return DEEPSEEK_CHOICE;
}

export interface KimiAccounting {
  readonly ownUncachedInputLastMinute: number;
  readonly ownOutputLastMinute: number;
  readonly otherSessionsUncachedInput: number;
}

export function routeKimiWithinBudget(
  choice: ModelChoice,
  accounting: KimiAccounting,
): ModelChoice {
  if (choice._tag === "NoModel" || choice.model !== KIMI) return choice;
  const remaining =
    KIMI_UNCACHED_PER_MINUTE -
    accounting.ownUncachedInputLastMinute -
    accounting.otherSessionsUncachedInput;
  return remaining <= 0 || accounting.ownOutputLastMinute >= KIMI_OUTPUT_PER_MINUTE
    ? DEEPSEEK_CHOICE
    : choice;
}

export interface MorphRateState {
  readonly modelId: string;
  readonly remainingTokens: number | null;
  readonly resetAtMs: number | null;
  readonly retryAfterMs: number | null;
  readonly observedAtMs: number;
}

const header = (headers: Headers | Record<string, string | undefined>, name: string) => {
  if (typeof Headers !== "undefined" && headers instanceof Headers) return headers.get(name);
  const record = headers as Readonly<Record<string, string | undefined>>;
  const key = Object.keys(record).find((entry) => entry.toLowerCase() === name.toLowerCase());
  return key ? record[key] : undefined;
};

const resetMilliseconds = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const date = Date.parse(value);
  return Number.isFinite(date)
    ? Math.max(0, date - DateTime.toEpochMillis(DateTime.nowUnsafe()))
    : null;
};

export function readMorphRateState(
  modelId: string,
  headers: Headers | Record<string, string | undefined>,
  now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): MorphRateState {
  return {
    modelId,
    remainingTokens: ["x-ratelimit-remaining-tokens", "x-ratelimit-remaining"].reduce<
      number | null
    >((value, name) => {
      if (value !== null) return value;
      const raw = header(headers, name);
      if (raw === null || raw === undefined || raw === "") return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : null;
    }, null),
    resetAtMs: resetMilliseconds(
      header(headers, "x-ratelimit-reset-tokens") ?? header(headers, "x-ratelimit-reset"),
    ),
    retryAfterMs: resetMilliseconds(header(headers, "retry-after")),
    observedAtMs: now,
  };
}

export function paceFromRateState(
  choice: ModelChoice,
  state: MorphRateState | null,
  expectedUncachedTokens = 0,
  expectedOutputTokens = 0,
): { readonly choice: ModelChoice; readonly waitMs: number } {
  if (choice._tag === "NoModel" || !state || state.modelId !== choice.model) {
    return { choice, waitMs: 0 };
  }
  const needed = expectedUncachedTokens + expectedOutputTokens;
  const exhausted = state.remainingTokens !== null && state.remainingTokens <= needed;
  return {
    choice,
    waitMs: Math.max(state.retryAfterMs ?? 0, exhausted ? (state.resetAtMs ?? 0) : 0),
  };
}
