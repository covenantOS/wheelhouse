import { describe, expect, it } from "@effect/vitest";

import { InputGuard } from "./inputGuard.ts";

describe("input guard", () => {
  it("treats the first observation as the baseline", () => {
    const guard = new InputGuard();
    guard.allowPid(1);
    expect(guard.observe(100, 1)).toBe(false);
    // Same tick, allowed foreground, still quiet.
    expect(guard.observe(100, 1)).toBe(false);
  });

  it("pauses on a human input tick and on foreign foreground", () => {
    const guard = new InputGuard();
    guard.allowPid(1);
    expect(guard.observe(100, 1)).toBe(false);
    expect(guard.observe(200, 1)).toBe(true);

    const other = new InputGuard();
    other.allowPid(1);
    expect(other.observe(50, 1)).toBe(false);
    expect(other.observe(50, 999)).toBe(true);
  });

  it("ignores ticks the agent itself caused", () => {
    const guard = new InputGuard();
    guard.allowPid(1);
    guard.observe(100, 1);
    guard.noteAgentTick(200);
    expect(guard.observe(200, 1)).toBe(false);
  });

  it("verdicts gate input while paused or stopped but never reads", () => {
    const guard = new InputGuard();
    guard.pause();
    expect(guard.verdict(true)).toMatchObject({ ok: false, code: "human-active" });
    expect(guard.verdict(false)).toEqual({ ok: true });
    guard.resume();
    guard.stop();
    expect(guard.verdict(false)).toMatchObject({ ok: false, code: "stopped" });
    expect(guard.verdict(true)).toMatchObject({ ok: false, code: "stopped" });
  });

  it("serializes input actions one at a time", async () => {
    const guard = new InputGuard();
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = guard.withLock(async () => {
      order.push("a-start");
      await gate;
      order.push("a-end");
    });
    const second = guard.withLock(async () => {
      order.push("b-start");
      order.push("b-end");
    });
    await Promise.resolve();
    expect(order).toEqual(["a-start"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);
  });

  it("does not read its own sends as a human while an input is in flight", () => {
    const guard = new InputGuard();
    guard.allowPid(1);
    guard.beginAgentInput(100);
    expect(guard.observe(150, 1)).toBe(false);
    guard.endAgentInput(150);
    expect(guard.observe(150, 1)).toBe(false);
    expect(guard.observe(160, 1)).toBe(true);
  });

  it("rebaselines after resume so the pause does not re-fire at once", () => {
    const guard = new InputGuard();
    guard.allowPid(1);
    guard.observe(100, 1);
    expect(guard.observe(200, 999)).toBe(true);
    guard.pause();
    guard.resume();
    expect(guard.observe(200, 999)).toBe(false);
    expect(guard.observe(200, 999)).toBe(false);
  });

  it("flags a foreground that is not driven by the agent between its own sends", () => {
    const guard = new InputGuard();
    guard.allowPid(1);
    guard.beginAgentInput(100);
    expect(guard.humanSince(100, 1)).toBe(false);
    expect(guard.humanSince(100, 5)).toBe(true);
    expect(guard.humanSince(101, 1)).toBe(true);
  });
});
