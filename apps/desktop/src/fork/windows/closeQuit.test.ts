import { assert, describe, it } from "@effect/vitest";

import { quitsWithLastVisibleWindow, type CloseQuitWindow } from "./closeQuit.ts";

const window = (visible: boolean, destroyed = false): CloseQuitWindow => ({
  isDestroyed: () => destroyed,
  isVisible: () => visible,
});

describe("quitsWithLastVisibleWindow", () => {
  it("quits when only hidden or destroyed windows remain", () => {
    assert.isTrue(
      quitsWithLastVisibleWindow({
        platform: "win32",
        quitting: false,
        others: [window(false), window(true, true)],
      }),
    );
  });

  it("stays open while another window is visible", () => {
    assert.isFalse(
      quitsWithLastVisibleWindow({
        platform: "win32",
        quitting: false,
        others: [window(false), window(true)],
      }),
    );
  });

  it("leaves a macOS app running and never asks twice", () => {
    const hiddenOnly = [window(false)];
    assert.isFalse(
      quitsWithLastVisibleWindow({ platform: "darwin", quitting: false, others: hiddenOnly }),
    );
    assert.isFalse(
      quitsWithLastVisibleWindow({ platform: "linux", quitting: true, others: hiddenOnly }),
    );
    assert.isFalse(quitsWithLastVisibleWindow({ platform: "linux", quitting: false, others: [] }));
  });
});
