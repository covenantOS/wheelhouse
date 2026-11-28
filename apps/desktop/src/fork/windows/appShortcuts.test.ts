import { assert, describe, it } from "@effect/vitest";

import { appShortcutFor } from "./appShortcuts.ts";

const press = (key: string, mods: Partial<Record<"ctrl" | "meta" | "alt" | "shift", boolean>>) => ({
  key,
  ctrl: mods.ctrl ?? false,
  meta: mods.meta ?? false,
  alt: mods.alt ?? false,
  shift: mods.shift ?? false,
});

describe("appShortcutFor", () => {
  it("answers quit and settings with Ctrl on Windows and Linux and Cmd on a Mac", () => {
    assert.strictEqual(appShortcutFor(press("q", { ctrl: true }), false), "quit");
    assert.strictEqual(appShortcutFor(press("Q", { ctrl: true }), false), "quit");
    assert.strictEqual(appShortcutFor(press(",", { ctrl: true }), false), "settings");
    assert.strictEqual(appShortcutFor(press("q", { meta: true }), true), "quit");
    assert.strictEqual(appShortcutFor(press(",", { meta: true }), true), "settings");
    assert.strictEqual(appShortcutFor(press("q", { meta: true }), false), null);
    assert.strictEqual(appShortcutFor(press("q", { ctrl: true }), true), null);
  });

  it("answers the window chords and leaves page keys alone", () => {
    assert.strictEqual(
      appShortcutFor(press("N", { ctrl: true, shift: true }), false),
      "new-browser-window",
    );
    assert.strictEqual(
      appShortcutFor(press("n", { ctrl: true, alt: true }), false),
      "new-little-window",
    );
    assert.strictEqual(
      appShortcutFor(press("M", { ctrl: true, shift: true }), false),
      "mission-control",
    );
    for (const key of ["c", "v", "x", "a", "z", "f", "r", "t", "w", "n"])
      assert.strictEqual(appShortcutFor(press(key, { ctrl: true }), false), null, key);
    assert.strictEqual(appShortcutFor(press("q", {}), false), null);
    assert.strictEqual(appShortcutFor(press("q", { ctrl: true, shift: true }), false), null);
    assert.strictEqual(appShortcutFor(press("q", { ctrl: true, meta: true }), false), null);
  });
});
