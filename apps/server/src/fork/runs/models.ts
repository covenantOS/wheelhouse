import {
  type ModelChoice,
  type ModelRouteRequest,
  type ModelStepKind,
  type PersonaId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  paceFromRateState,
  readMorphRateState,
  routeKimiWithinBudget,
  routeStep as chooseModel,
  type KimiAccounting,
  type MorphRateState,
} from "../../../../../packages/agent-runtime/src/models.ts";

export const routeStep = (request: ModelRouteRequest): ModelChoice => chooseModel(request);

export class ModelRouter extends Context.Service<
  ModelRouter,
  {
    readonly route: (request: ModelRouteRequest) => Effect.Effect<ModelChoice>;
    readonly setPersonaPins: (
      personaId: PersonaId,
      pins: Partial<Record<ModelStepKind, ModelChoice>>,
    ) => Effect.Effect<void>;
    readonly recordRateHeaders: (
      modelId: string,
      headers: Headers | Record<string, string | undefined>,
    ) => Effect.Effect<MorphRateState>;
    readonly pace: (
      choice: ModelChoice,
      expectedUncachedTokens?: number,
      expectedOutputTokens?: number,
    ) => Effect.Effect<{ readonly choice: ModelChoice; readonly waitMs: number }>;
  }
>()("t3/fork/runs/models/ModelRouter") {}

export const layer = Layer.sync(ModelRouter, () => {
  const pins = new Map<string, Partial<Record<ModelStepKind, ModelChoice>>>();
  const rates = new Map<string, MorphRateState>();
  const accounting: KimiAccounting = {
    ownUncachedInputLastMinute: 0,
    ownOutputLastMinute: 0,
    otherSessionsUncachedInput: 0,
  };
  return ModelRouter.of({
    route: Effect.fn("ModelRouter.route")((request) =>
      Effect.sync(() =>
        routeKimiWithinBudget(
          chooseModel(request, request.personaId ? (pins.get(request.personaId) ?? {}) : {}),
          accounting,
        ),
      ),
    ),
    setPersonaPins: Effect.fn("ModelRouter.setPersonaPins")((personaId, next) =>
      Effect.sync(() => {
        pins.set(personaId, next);
      }),
    ),
    recordRateHeaders: Effect.fn("ModelRouter.recordRateHeaders")((modelId, headers) =>
      Effect.sync(() => {
        const state = readMorphRateState(modelId, headers);
        rates.set(modelId, state);
        return state;
      }),
    ),
    pace: Effect.fn("ModelRouter.pace")(
      (choice, expectedUncachedTokens = 0, expectedOutputTokens = 0) =>
        Effect.sync(() =>
          paceFromRateState(
            choice,
            choice._tag === "Model" ? (rates.get(choice.model) ?? null) : null,
            expectedUncachedTokens,
            expectedOutputTokens,
          ),
        ),
    ),
  });
});
