import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import { browserTrayTemplate } from "./BrowserTray.ts";

it.effect("tray exposes both window commands as well as agent controls", () =>
  Effect.sync(() => {
    const openBrowserWindow = vi.fn();
    const openLittleWindow = vi.fn();
    const stopAll = vi.fn();
    const template = browserTrayTemplate(
      { active: true, driving: true, count: 1 },
      { openBrowserWindow, openLittleWindow, stopAll },
      "linux",
    );
    const browser = template.find((item) => item.label === "New Browser Window");
    const little = template.find((item) => item.label === "New Little Arc Window");
    const stop = template.find((item) => item.label === "Stop all agents");
    assert.strictEqual(browser?.accelerator, "CmdOrCtrl+Shift+N");
    assert.strictEqual(little?.accelerator, "CmdOrCtrl+Alt+N");
    assert.strictEqual(stop?.accelerator, "Ctrl+Shift+Backspace");
    browser?.click?.({} as never, undefined, {} as never);
    little?.click?.({} as never, undefined, {} as never);
    stop?.click?.({} as never, undefined, {} as never);
    assert.strictEqual(openBrowserWindow.mock.calls.length, 1);
    assert.strictEqual(openLittleWindow.mock.calls.length, 1);
    assert.strictEqual(stopAll.mock.calls.length, 1);
  }),
);
