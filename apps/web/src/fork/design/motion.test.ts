import { describe, expect, it } from "vite-plus/test";

import {
  SPRING,
  cursorTravelMs,
  rubberBand,
  springCoefficients,
  springPeak,
  springSettleTime,
  springToLinear,
  springValue,
  stampRotation,
  swipeTargetPage,
} from "./motion";

describe("springs", () => {
  it("turns response and damping ratio into Core Animation coefficients", () => {
    const { stiffness, damping } = springCoefficients({ response: 0.25, dampingRatio: 0.75 });
    expect(stiffness).toBeCloseTo(((2 * Math.PI) / 0.25) * ((2 * Math.PI) / 0.25), 6);
    expect(damping).toBeCloseTo((4 * Math.PI * 0.75) / 0.25, 6);
  });

  it("starts at zero and ends at one for every preset", () => {
    for (const spec of Object.values(SPRING)) {
      expect(springValue(spec, 0).value).toBeCloseTo(0, 6);
      expect(springValue(spec, springSettleTime(spec)).value).toBeCloseTo(1, 2);
    }
  });

  it("matches Dia's measured sidebar spring: 90% of travel within 100 ms, at rest by about 0.3 s", () => {
    expect(springValue(SPRING.sidebar, 0.1).value).toBeGreaterThan(0.85);
    expect(springSettleTime(SPRING.sidebar)).toBeLessThan(0.36);
  });

  it("lands the space settle 98% of the way at Dia's 250 ms", () => {
    expect(springValue(SPRING.space, 0.25).value).toBeGreaterThan(0.98);
  });

  it("never overshoots on the critically damped space settle", () => {
    expect(springPeak(SPRING.space)).toBeLessThanOrEqual(1.0001);
  });

  it("keeps the stamp's overshoot visible but small", () => {
    const peak = springPeak(SPRING.stamp);
    expect(peak).toBeGreaterThan(1.05);
    expect(peak).toBeLessThan(1.2);
  });

  it("keeps interface springs at rest within their budgets", () => {
    const budgets: Record<string, number> = { sheet: 0.5, space: 0.42 };
    for (const [name, spec] of Object.entries(SPRING)) {
      const limit = budgets[name] ?? 0.4;
      expect(springSettleTime(spec), name).toBeLessThan(limit);
    }
  });

  it("emits a CSS linear() easing that ends exactly at one", () => {
    const { easing, durationMs } = springToLinear(SPRING.popover, { samples: 20 });
    expect(easing.startsWith("linear(0, ")).toBe(true);
    expect(easing.endsWith(", 1)")).toBe(true);
    expect(easing.split(",").length).toBe(21);
    expect(durationMs).toBeGreaterThan(150);
  });
});

describe("gestures", () => {
  it("rubber-bands overscroll with Dia's curve", () => {
    expect(rubberBand(0)).toBe(0);
    expect(rubberBand(100)).toBeCloseTo(255 * (1 - 1 / ((0.15 * 100) / 255 + 1)), 6);
    expect(rubberBand(-100)).toBeCloseTo(-rubberBand(100), 6);
    expect(rubberBand(10_000)).toBeLessThan(255);
  });

  it("pages forward on a flick even below the halfway point", () => {
    expect(
      swipeTargetPage({ fromPage: 1, position: 1.2, velocityPxPerSecond: 40, pageCount: 4 }),
    ).toBe(2);
  });

  it("returns to the nearest page on a slow release", () => {
    expect(
      swipeTargetPage({ fromPage: 1, position: 1.4, velocityPxPerSecond: 2, pageCount: 4 }),
    ).toBe(1);
  });

  it("never skips more than one page from where the swipe began", () => {
    expect(
      swipeTargetPage({ fromPage: 0, position: 1.8, velocityPxPerSecond: 900, pageCount: 6 }),
    ).toBe(1);
    expect(
      swipeTargetPage({ fromPage: 0, position: -0.4, velocityPxPerSecond: -900, pageCount: 6 }),
    ).toBe(0);
  });
});

describe("agent motion", () => {
  it("scales cursor travel by speed mode and teleports in Lightning", () => {
    expect(cursorTravelMs(400, "lightning")).toBe(0);
    expect(cursorTravelMs(400, "quick")).toBe(cursorTravelMs(400) / 2);
    expect(cursorTravelMs(10)).toBe(160);
    expect(cursorTravelMs(5000)).toBe(420);
  });

  it("gives each stamp a stable tilt between -7 and -2 degrees", () => {
    expect(stampRotation("approval-1")).toBe(stampRotation("approval-1"));
    for (const id of ["a", "b", "approval-42", "run-9"]) {
      expect(stampRotation(id)).toBeGreaterThanOrEqual(-7);
      expect(stampRotation(id)).toBeLessThanOrEqual(-2);
    }
  });
});
