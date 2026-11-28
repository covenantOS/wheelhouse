import { MODEL_STEP_KINDS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { routeStep } from "./models.ts";

describe("ModelRouter stub", () => {
  it("routes replay to no model and routine steps to DeepSeek on Morph", () => {
    expect(routeStep({ kind: "replay", personaId: null, callerHasVision: false })).toEqual({
      _tag: "NoModel",
    });
    for (const kind of ["act", "extract", "manual"] as const) {
      expect(routeStep({ kind, personaId: null, callerHasVision: false })).toMatchObject({
        model: "morph/morph-dsv41flash-1017",
      });
    }
  });

  it("routes judgment to Kimi and vision to Claude only when the caller cannot see", () => {
    expect(routeStep({ kind: "plan", personaId: null, callerHasVision: false })).toMatchObject({
      model: "morph/morph-kimik31",
    });
    expect(routeStep({ kind: "vision", personaId: null, callerHasVision: true })).toEqual({
      _tag: "NoModel",
    });
    expect(routeStep({ kind: "vision", personaId: null, callerHasVision: false })).toMatchObject({
      providerInstanceId: "claudeAgent",
    });
  });

  it("has a route for every step kind", () => {
    for (const kind of MODEL_STEP_KINDS) {
      expect(routeStep({ kind, personaId: null, callerHasVision: false })._tag).toBeDefined();
    }
  });
});
