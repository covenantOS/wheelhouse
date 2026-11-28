import { assert, describe, it } from "@effect/vitest";

import {
  captionHeightFor,
  defaultChromeColors,
  effectiveMaterial,
  micaSupported,
  windowChromeOptions,
  windowsBuildFromRelease,
  type ChromeInputs,
} from "./windowChrome.ts";

const inputs = (overrides: Partial<ChromeInputs> = {}): ChromeInputs => ({
  platform: "win32",
  kind: "browser",
  material: "solid",
  windowsBuild: 22631,
  colors: defaultChromeColors(false),
  ...overrides,
});

describe("windowChromeOptions", () => {
  it("reads the Windows build from os.release", () => {
    assert.strictEqual(windowsBuildFromRelease("10.0.22631"), 22631);
    assert.strictEqual(windowsBuildFromRelease("10.0.19045"), 19045);
    assert.isNull(windowsBuildFromRelease("7.0.0-38-generic"));
    assert.isNull(windowsBuildFromRelease("23.4.0"));
  });

  it("uses a native overlay on Windows with the space paper as its color", () => {
    const options = windowChromeOptions(
      inputs({ colors: { frameColor: "#d8def9", symbolColor: "#101322", dark: false } }),
    );
    assert.deepStrictEqual(options.titleBarOverlay, {
      color: "#d8def9",
      symbolColor: "#101322",
      height: 40,
    });
    assert.strictEqual(options.titleBarStyle, "hidden");
    assert.notProperty(options, "frame");
    assert.strictEqual(options.backgroundColor, "#d8def9");
  });

  it("keeps macOS and Linux frameless without an overlay", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const options = windowChromeOptions(inputs({ platform }));
      assert.deepStrictEqual(options, {
        frame: false,
        titleBarStyle: "hiddenInset",
        backgroundColor: "#0b0d0f",
      });
    }
  });

  it("only asks for Mica on a Windows 11 22H2 browser window", () => {
    assert.isTrue(micaSupported(inputs({ material: "mica" })));
    assert.isFalse(micaSupported(inputs({ windowsBuild: 22000 })));
    assert.isFalse(micaSupported(inputs({ windowsBuild: null })));
    assert.isFalse(micaSupported(inputs({ platform: "darwin" })));
    assert.isFalse(micaSupported(inputs({ kind: "little" })));
    assert.strictEqual(effectiveMaterial(inputs({ material: "mica", kind: "little" })), "solid");
  });

  it("makes the window and the caption background transparent only under Mica", () => {
    const mica = windowChromeOptions(inputs({ material: "mica" }));
    assert.strictEqual(mica.backgroundMaterial, "mica");
    assert.strictEqual(mica.backgroundColor, "#00000000");
    assert.strictEqual(mica.titleBarOverlay?.color, "#00000000");

    for (const material of ["solid", "mica"] as const) {
      const fallback = windowChromeOptions(
        inputs({ material, windowsBuild: 19045, colors: defaultChromeColors(true) }),
      );
      assert.notProperty(fallback, "backgroundMaterial");
      assert.notStrictEqual(fallback.backgroundColor, "#00000000");
      assert.strictEqual(fallback.backgroundColor, "#14161d");
    }
  });

  it("sizes the caption strip to the header it sits in", () => {
    assert.strictEqual(captionHeightFor("browser"), 40);
    assert.strictEqual(captionHeightFor("little"), 48);
    assert.strictEqual(windowChromeOptions(inputs({ kind: "little" })).titleBarOverlay?.height, 48);
  });
});
