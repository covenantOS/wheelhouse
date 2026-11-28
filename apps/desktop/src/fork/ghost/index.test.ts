import { describe, expect, it } from "vite-plus/test";

import { ghostExpression, previewFor, type GhostCdpSession } from "./index.ts";

describe("ghost preview", () => {
  it("draws and removes its target without revealing typed secrets", async () => {
    const expressions: string[] = [];
    const cdp: GhostCdpSession = {
      send: async (method, params) => {
        expect(method).toBe("Runtime.evaluate");
        expressions.push(String(params?.["expression"]));
        return { result: { value: true } };
      },
    };
    const controller = new AbortController();
    const showing = previewFor(
      cdp,
      {
        x: 20,
        y: 40,
        width: 180,
        height: 30,
        typedText: "correct horse battery staple",
      },
      "careful",
      controller.signal,
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(expressions).toHaveLength(1);
    expect(expressions[0]).not.toContain("correct horse battery staple");
    expect(expressions[0]).toContain("••••••••");
    expect(expressions[0]).toContain(" Esc to stop this action ".trim());
    controller.abort();
    await showing;
    expect(expressions).toHaveLength(2);
    expect(expressions[1]).toContain("current.remove()");
    expect(expressions[1]).toContain("if (!false) return true");
  });

  it("labels Step and can be generated for reduced-motion shells", () => {
    const expression = ghostExpression("test", { x: 0, y: 0, width: 20, height: 20 }, "step");
    expect(expression).toContain("Waiting for Next");
    expect(expression).toContain("pointer-events:none");
  });
});
