import { describe, expect, it } from "vite-plus/test";

import {
  nextShareChoice,
  readPinnedShare,
  resolveShareThisTab,
  writePinnedShare,
} from "./panelShare.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe("share this tab", () => {
  it("turns on by itself when the message points at the page", () => {
    expect(resolveShareThisTab({ choice: "auto", prompt: "tell me about this page" })).toBe(true);
    expect(resolveShareThisTab({ choice: "auto", prompt: "plan my week" })).toBe(false);
  });

  it("an explicit choice beats the message", () => {
    expect(resolveShareThisTab({ choice: "off", prompt: "tell me about this page" })).toBe(false);
    expect(resolveShareThisTab({ choice: "on", prompt: "plan my week" })).toBe(true);
  });

  it("the switch flips whatever the chip currently shows", () => {
    expect(nextShareChoice({ choice: "auto", prompt: "look at this" })).toBe("off");
    expect(nextShareChoice({ choice: "auto", prompt: "plan my week" })).toBe("on");
  });

  it("pins the share on through storage, and survives a storage that throws", () => {
    const storage = memoryStorage();
    writePinnedShare(storage, true);
    expect(readPinnedShare(storage)).toBe(true);
    writePinnedShare(storage, false);
    expect(readPinnedShare(storage)).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readPinnedShare(broken)).toBe(false);
    expect(() => writePinnedShare(broken, true)).not.toThrow();
  });
});
