import { describe, expect, it } from "vite-plus/test";

import { lockHeadline, withoutLock } from "./lockModel";

describe("secret lock banner", () => {
  it("names the one locked tab, and counts several", () => {
    expect(lockHeadline(1)).toBe(
      "Wheelhouse is keeping this tab locked because a password is filled.",
    );
    expect(lockHeadline(3)).toBe(
      "Wheelhouse is keeping 3 tabs locked because a password is filled.",
    );
  });

  it("drops an unlocked tab from the list at once", () => {
    const locks = [
      { tabId: "a", failures: 2, sinceMs: 1 },
      { tabId: "b", failures: 3, sinceMs: 2 },
    ];
    expect(withoutLock(locks, "a")).toEqual([locks[1]]);
  });
});
