import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Files } from "../files/FilesService.ts";
import { PlanPortsService, PlanStepFailed, type PlanStepContext } from "./plan.ts";

const failed = ({ step }: PlanStepContext, message: string) =>
  new PlanStepFailed({ stepId: step.id, message });

/**
 * Cross-app plan runners: document reads run through `files_read` (redacted), while Keystone steps
 * stay deferred until Stage 1B wires Keystone Cloud API Anything.
 */
export const layerPlanPorts = Layer.effect(
  PlanPortsService,
  Effect.gen(function* () {
    const files = yield* Files;
    return {
      keystone: Effect.fn("PlanPortsService.keystone")(function* (context: PlanStepContext) {
        const target = context.step.target;
        if (target._tag !== "Keystone") return yield* failed(context, "Not a Keystone step.");
        // Stage 1B hook: execute Keystone plan step against Keystone Cloud here.
        return yield* failed(
          context,
          "Keystone proxy was removed in Stage 1A; Stage 1B wires Keystone Cloud.",
        );
      }),
      read: Effect.fn("PlanPortsService.read")(function* (context: PlanStepContext) {
        const target = context.step.target;
        if (target._tag !== "File") return yield* failed(context, "Not a file step.");
        return yield* files
          .read(target.path)
          .pipe(Effect.mapError(() => failed(context, `Cannot read ${target.path}`)));
      }),
    };
  }),
);
