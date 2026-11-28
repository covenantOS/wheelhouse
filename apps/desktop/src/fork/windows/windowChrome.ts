// @effect-diagnostics nodeBuiltinImport:off -- the Windows build number comes from os.release().
import * as NodeOS from "node:os";

import type { BrowserWindowKind, BrowserWindowMaterial } from "@t3tools/contracts";
import * as Context from "effect/Context";

const BROWSER_CAPTION_HEIGHT = 40;
const LITTLE_CAPTION_HEIGHT = 48;
const MICA_MIN_WINDOWS_BUILD = 22621;

const SOLID_BACKGROUND = "#0b0d0f";
const WINDOWS_FRAME_LIGHT = "#e8eaf4";
const WINDOWS_FRAME_DARK = "#14161d";
const WINDOWS_SYMBOL_LIGHT = "#1d2233";
const WINDOWS_SYMBOL_DARK = "#eceef7";
const TRANSPARENT = "#00000000";

export interface ChromeColors {
  readonly frameColor: string;
  readonly symbolColor: string;
  readonly dark: boolean;
}

export interface ChromeInputs {
  readonly platform: NodeJS.Platform;
  readonly kind: BrowserWindowKind;
  readonly material: BrowserWindowMaterial;
  readonly windowsBuild: number | null;
  readonly colors: ChromeColors;
}

export interface WindowChromeOptions {
  readonly frame?: false;
  readonly titleBarStyle: "hidden" | "hiddenInset";
  readonly titleBarOverlay?: {
    readonly color: string;
    readonly symbolColor: string;
    readonly height: number;
  };
  readonly backgroundColor: string;
  readonly backgroundMaterial?: "mica";
}

export const captionHeightFor = (kind: BrowserWindowKind): number =>
  kind === "little" ? LITTLE_CAPTION_HEIGHT : BROWSER_CAPTION_HEIGHT;

/** The Windows build number; null when the OS release is not a Windows one. Tests override it. */
export const WindowsBuild = Context.Reference<number | null>(
  "@t3tools/desktop/fork/windows/windowChrome/WindowsBuild",
  { defaultValue: () => windowsBuildFromRelease(NodeOS.release()) },
);

export const defaultChromeColors = (dark: boolean): ChromeColors => ({
  frameColor: dark ? WINDOWS_FRAME_DARK : WINDOWS_FRAME_LIGHT,
  symbolColor: dark ? WINDOWS_SYMBOL_DARK : WINDOWS_SYMBOL_LIGHT,
  dark,
});

/** The build number of a Windows `os.release()` string such as `10.0.22631`, else null. */
export const windowsBuildFromRelease = (release: string): number | null => {
  const build = Number(release.split(".")[2]);
  return Number.isInteger(build) && build > 0 ? build : null;
};

/**
 * Mica is a Windows 11 22H2 (build 22621) feature, Browser windows only: Little Arc's chrome
 * paints an opaque card, so a backdrop would show nothing and acrylic drags badly.
 */
export const micaSupported = (inputs: ChromeInputs): boolean =>
  inputs.platform === "win32" &&
  inputs.kind === "browser" &&
  inputs.windowsBuild !== null &&
  inputs.windowsBuild >= MICA_MIN_WINDOWS_BUILD;

export const effectiveMaterial = (inputs: ChromeInputs): BrowserWindowMaterial =>
  inputs.material === "mica" && micaSupported(inputs) ? "mica" : "solid";

/**
 * Windows keeps its native frame and draws the system caption buttons through `titleBarOverlay`;
 * macOS and Linux stay frameless. The background is opaque unless Mica is asked for and supported.
 */
export const windowChromeOptions = (inputs: ChromeInputs): WindowChromeOptions => {
  if (inputs.platform === "win32") {
    const mica = effectiveMaterial(inputs) === "mica";
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: {
        color: mica ? TRANSPARENT : inputs.colors.frameColor,
        symbolColor: inputs.colors.symbolColor,
        height: captionHeightFor(inputs.kind),
      },
      backgroundColor: mica ? TRANSPARENT : inputs.colors.frameColor,
      ...(mica ? { backgroundMaterial: "mica" as const } : {}),
    };
  }
  return { frame: false, titleBarStyle: "hiddenInset", backgroundColor: SOLID_BACKGROUND };
};

export const captionOverlayFor = (inputs: ChromeInputs): boolean => inputs.platform === "win32";
