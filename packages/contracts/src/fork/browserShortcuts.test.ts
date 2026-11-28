import { describe, expect, it } from "vite-plus/test";

import { browserShortcutFor, type ShortcutKeyEvent } from "./browserShortcuts.ts";

const key = (init: Partial<ShortcutKeyEvent> & { key: string }): ShortcutKeyEvent => ({
  ctrl: false,
  meta: false,
  alt: false,
  shift: false,
  ...init,
});

describe("browser shortcuts", () => {
  it("maps the Arc shortcuts on Windows and Linux with Ctrl", () => {
    expect(browserShortcutFor(key({ key: "t", ctrl: true }), false)).toBe("new-tab");
    expect(browserShortcutFor(key({ key: "T", ctrl: true, shift: true }), false)).toBe(
      "reopen-closed-tab",
    );
    expect(browserShortcutFor(key({ key: "l", ctrl: true }), false)).toBe("open-location");
    expect(browserShortcutFor(key({ key: "w", ctrl: true }), false)).toBe("close-tab");
    expect(browserShortcutFor(key({ key: "s", ctrl: true }), false)).toBe("toggle-sidebar");
    expect(browserShortcutFor(key({ key: "C", ctrl: true, shift: true }), false)).toBe("copy-url");
    expect(browserShortcutFor(key({ key: "3", ctrl: true }), false)).toBe("select-space-3");
    expect(browserShortcutFor(key({ key: "Tab", ctrl: true }), false)).toBe("next-tab");
    expect(browserShortcutFor(key({ key: "Tab", ctrl: true, shift: true }), false)).toBe(
      "previous-tab",
    );
  });

  it("maps the same shortcuts on a Mac with Cmd and ignores Ctrl there", () => {
    expect(browserShortcutFor(key({ key: "t", meta: true }), true)).toBe("new-tab");
    expect(browserShortcutFor(key({ key: "s", meta: true }), true)).toBe("toggle-sidebar");
    expect(browserShortcutFor(key({ key: "1", meta: true }), true)).toBe("select-space-1");
    expect(browserShortcutFor(key({ key: "t", ctrl: true }), true)).toBeNull();
  });

  it("ignores Windows-key chords, Alt chords, bare keys and ctrl+0", () => {
    expect(browserShortcutFor(key({ key: "t", ctrl: true, meta: true }), false)).toBeNull();
    expect(browserShortcutFor(key({ key: "t", ctrl: true, alt: true }), false)).toBeNull();
    expect(browserShortcutFor(key({ key: "t" }), false)).toBeNull();
    expect(browserShortcutFor(key({ key: "0", ctrl: true }), false)).toBeNull();
    expect(browserShortcutFor(key({ key: "s", ctrl: true, shift: true }), false)).toBeNull();
  });
});
