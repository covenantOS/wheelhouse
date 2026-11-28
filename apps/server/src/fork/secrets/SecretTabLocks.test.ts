import { describe, expect, it } from "vite-plus/test";

import { makeSecretRegistry } from "./redact.ts";
import { makeSecretTabs } from "./SecretTabs.ts";

const TAB = "tab_stuck";

const setup = (probe: () => Promise<boolean | null>) => {
  let clock = 1_000;
  const naps: number[] = [];
  const tabs = makeSecretTabs(
    probe,
    makeSecretRegistry(),
    () => clock,
    async (ms) => {
      naps.push(ms);
    },
  );
  const settled = (tab = TAB) => tabs.beginFill(tab)(true);
  const read = () =>
    tabs.admit(TAB, "evaluate", { expression: "1" }).then(
      () => "open",
      () => "refused",
    );
  return {
    tabs,
    naps,
    settled,
    read,
    advance: (ms: number) => {
      clock += ms;
    },
  };
};

describe("a lock that cannot be cleared", () => {
  it("retries a failing probe a bounded number of times before it counts as failed", async () => {
    let calls = 0;
    const { tabs, settled, read, naps } = setup(async () => {
      calls += 1;
      return null;
    });
    settled();
    expect(await read()).toBe("refused");
    expect(calls).toBe(3);
    expect(naps).toEqual([150, 300]);
    expect(tabs.locks()).toEqual([]);
  });

  it("recovers when a retry gets an answer", async () => {
    let calls = 0;
    const { tabs, settled, read } = setup(async () => {
      calls += 1;
      return calls < 3 ? null : false;
    });
    settled();
    expect(await read()).toBe("open");
    expect(tabs.isMarked(TAB)).toBe(false);
  });

  it("reports the tab as stuck once probes keep failing, and stops hammering the desktop", async () => {
    let calls = 0;
    const { tabs, settled, read, advance } = setup(async () => {
      calls += 1;
      return null;
    });
    settled();
    await read();
    advance(2_000);
    await read();
    expect(tabs.locks()).toEqual([{ tabId: TAB, failures: 2, sinceMs: 1_000 }]);
    const before = calls;
    advance(2_000);
    await read();
    expect(calls - before).toBe(1);
  });

  it("opens at once when Will unlocks it, and a later fill locks it again", async () => {
    const { tabs, settled, read, advance } = setup(async () => null);
    settled();
    await read();
    advance(2_000);
    await read();
    const gesture = tabs.requestUnlock(TAB)!;
    expect(tabs.unlock(TAB, gesture)).toBe(true);
    expect(tabs.locks()).toEqual([]);
    expect(await read()).toBe("open");
    expect(tabs.requestUnlock(TAB)).toBeNull();
    expect(tabs.unlock(TAB, gesture)).toBe(false);
    settled();
    expect(tabs.isMarked(TAB)).toBe(true);
    expect(await read()).toBe("refused");
  });

  it("clears the stuck state when the desktop answers again", async () => {
    let answer: boolean | null = null;
    const { tabs, settled, read, advance } = setup(async () => answer);
    settled();
    await read();
    advance(2_000);
    await read();
    expect(tabs.locks()).toHaveLength(1);
    answer = true;
    advance(2_000);
    expect(await read()).toBe("refused");
    expect(tabs.locks()).toEqual([]);
  });
});
