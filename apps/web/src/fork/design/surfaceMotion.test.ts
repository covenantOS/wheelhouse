import { describe, expect, it } from "vite-plus/test";

import { springEasing } from "./motion";
import {
  PEEK_ENTER,
  PEEK_EXIT,
  SPLIT_REVEAL,
  insetClip,
  motionFrames,
  peekExpandPlan,
  planDurationMs,
  sidebarSlidePlan,
} from "./surfaceMotion";

describe("surface motion plans", () => {
  it("starts from the first pose with no transition, then transitions every track to the second", () => {
    const [first, second] = motionFrames(PEEK_ENTER);
    expect(first).toMatchObject({
      transform: "translateY(14px) scale(0.955)",
      opacity: 0,
      transition: "none",
    });
    expect(second.transform).toBe("translateY(0) scale(1)");
    expect(second.transition).toBe(
      `transform ${springEasing("peek").durationMs}ms ${springEasing("peek").easing}, opacity 140ms cubic-bezier(0, 0, 0.58, 1)`,
    );
  });

  it("holds the Peek exit pose so the page stays hidden until the overlay unmounts", () => {
    expect(PEEK_EXIT.hold).toBe(true);
    expect(motionFrames(PEEK_EXIT)[1].opacity).toBe(0);
    expect(planDurationMs(PEEK_EXIT)).toBe(150);
  });

  it("clips the expanded page from the Peek card to the full card", () => {
    const plan = peekExpandPlan({ top: 40.4, right: 100, bottom: 60, left: 99.6 });
    expect(plan.from.clipPath).toBe("inset(40px 100px 60px 100px round 14px)");
    expect(plan.to.clipPath).toBe("inset(0px 0px 0px 0px round 10px)");
    expect(planDurationMs(plan)).toBe(260);
  });

  it("never emits a negative inset", () => {
    expect(insetClip({ top: -3, right: 0, bottom: 0, left: 0 }, 8)).toBe(
      "inset(0px 0px 0px 0px round 8px)",
    );
  });

  it("reveals a new split pane from its right edge", () => {
    expect(SPLIT_REVEAL.from.clipPath).toBe("inset(0px 0px 0px 100% round 8px)");
    expect(planDurationMs(SPLIT_REVEAL)).toBe(240);
  });

  it("slides the page with the sidebar on the sidebar spring", () => {
    const plan = sidebarSlidePlan(-240.4);
    expect(plan.from.transform).toBe("translateX(-240px)");
    expect(planDurationMs(plan)).toBe(springEasing("sidebar").durationMs);
  });
});
