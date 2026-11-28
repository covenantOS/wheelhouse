import { describe, expect, it, vi } from "vite-plus/test";

import { unlockWithHuman, type UnlockSteps } from "./humanUnlock.ts";

const steps = (overrides: Partial<UnlockSteps> = {}) => {
  const order: string[] = [];
  const all: UnlockSteps = {
    confirm: vi.fn(async () => {
      order.push("confirm");
      return true;
    }),
    begin: vi.fn(async () => {
      order.push("begin");
      return "gesture-1";
    }),
    finish: vi.fn(async () => {
      order.push("finish");
      return true;
    }),
    ...overrides,
  };
  return { all, order };
};

describe("unlocking a stuck tab", () => {
  it("asks Will in a native dialog before it asks the server for a gesture, then spends it at once", async () => {
    const { all, order } = steps();
    expect(await unlockWithHuman(all, "tab_1")).toBe(true);
    expect(order).toEqual(["confirm", "begin", "finish"]);
    expect(all.finish).toHaveBeenCalledWith("tab_1", "gesture-1");
  });

  it("does nothing when Will declines or closes the dialog", async () => {
    const { all } = steps({ confirm: vi.fn(async () => false) });
    expect(await unlockWithHuman(all, "tab_1")).toBe(false);
    expect(all.begin).not.toHaveBeenCalled();
    expect(all.finish).not.toHaveBeenCalled();
  });

  it("does nothing when the server no longer reports the tab stuck", async () => {
    const { all } = steps({ begin: vi.fn(async () => null) });
    expect(await unlockWithHuman(all, "tab_1")).toBe(false);
    expect(all.finish).not.toHaveBeenCalled();
  });

  it("never reuses a gesture for a second unlock", async () => {
    const begin = vi.fn().mockResolvedValueOnce("g1").mockResolvedValueOnce("g2");
    const { all } = steps({ begin });
    await unlockWithHuman(all, "tab_1");
    await unlockWithHuman(all, "tab_1");
    expect(vi.mocked(all.finish).mock.calls.map((call) => call[1])).toEqual(["g1", "g2"]);
  });
});
