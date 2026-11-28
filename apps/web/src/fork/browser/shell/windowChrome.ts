import type {
  BrowserWindowId,
  BrowserWindowMaterial,
  SlpBrowserBridge,
  WindowChromeState,
} from "@t3tools/contracts";
import { useEffect, useRef, useState, type RefObject } from "react";

export type ShellPlatform = "win32" | "darwin" | "linux";

export interface ChromeTokens {
  readonly paper: string;
  readonly ink: string;
}

/** The browser shell's frame paper and ink; Carbon Copy space tokens. */
export const FRAME_CHROME_TOKENS: ChromeTokens = { paper: "--wh-frame", ink: "--wh-frame-ink" };
/** Little Arc paints its header with the plain card and foreground. */
export const LITTLE_CHROME_TOKENS: ChromeTokens = { paper: "--card", ink: "--foreground" };

const MICA_ROOT_CLASS = "wh-mica";

export function detectShellPlatform(platform: string): ShellPlatform {
  if (/^win/i.test(platform)) return "win32";
  if (/mac|iphone|ipad/i.test(platform)) return "darwin";
  return "linux";
}

const toHex = (channel: number) => channel.toString(16).padStart(2, "0");

/** Resolve any CSS color (oklch, color-mix, var) to `#rrggbb` through a canvas pixel. */
function cssColorToHex(value: string): string | null {
  if (typeof document === "undefined") return null;
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (context === null) return null;
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = "#000000";
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  if (r === undefined || g === undefined || b === undefined || a !== 255) return null;
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function resolveToken(root: HTMLElement, token: string): string | null {
  const probe = document.createElement("span");
  probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;color:var(${token})`;
  root.append(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  return cssColorToHex(resolved);
}

export interface ResolvedChrome {
  readonly frameColor: string;
  readonly symbolColor: string;
  readonly dark: boolean;
}

function readChrome(root: HTMLElement, tokens: ChromeTokens): ResolvedChrome | null {
  const frameColor = resolveToken(root, tokens.paper);
  const symbolColor = resolveToken(root, tokens.ink);
  if (frameColor === null || symbolColor === null) return null;
  return {
    frameColor,
    symbolColor,
    dark: document.documentElement.classList.contains("dark"),
  };
}

export interface WindowChromeAttributes {
  readonly "data-platform": ShellPlatform;
  readonly "data-caption-overlay": "true" | "false";
  readonly "data-window-material": BrowserWindowMaterial;
}

const SOLID_STATE: WindowChromeState = { material: "solid", captionOverlay: false };

/**
 * Keeps a Windows window's native caption buttons the color of its title bar: on mount, on space
 * color and theme changes, and on focus. The renderer paints Mica only while main reports it applied.
 */
export function useWindowChrome(options: {
  readonly bridge: SlpBrowserBridge | undefined;
  readonly windowId: BrowserWindowId;
  readonly platform: ShellPlatform;
  readonly rootRef: RefObject<HTMLElement | null>;
  readonly tokens: ChromeTokens;
  readonly ready: boolean;
  readonly colorKey: string | null;
}): WindowChromeAttributes {
  const { bridge, windowId, platform, rootRef, tokens, ready, colorKey } = options;
  const [state, setState] = useState<WindowChromeState>(SOLID_STATE);
  const lastSent = useRef<string>("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the main process's caption and material state for this window
  useEffect(() => {
    if (platform !== "win32" || !ready || bridge === undefined) return;
    let cancelled = false;
    const push = () => {
      const root = rootRef.current;
      if (root === null) return;
      const chrome = readChrome(root, tokens);
      if (chrome === null) return;
      const key = `${colorKey}|${chrome.frameColor}|${chrome.symbolColor}|${chrome.dark}`;
      if (key === lastSent.current) return;
      lastSent.current = key;
      void bridge
        .setWindowChrome({ windowId, ...chrome })
        .then((next) => {
          if (!cancelled) setState(next);
        })
        .catch(() => {
          if (!cancelled) setState(SOLID_STATE);
        });
    };
    push();
    const observer = new MutationObserver(push);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    const refresh = () => {
      lastSent.current = "";
      push();
    };
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      observer.disconnect();
      window.removeEventListener("focus", refresh);
    };
  }, [bridge, windowId, platform, rootRef, tokens, ready, colorKey]);

  const mica = platform === "win32" && state.material === "mica";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the Mica backdrop needs the page's own background transparent, which only the root element controls
  useEffect(() => {
    document.documentElement.classList.toggle(MICA_ROOT_CLASS, mica);
    return () => document.documentElement.classList.remove(MICA_ROOT_CLASS);
  }, [mica]);

  return {
    "data-platform": platform,
    "data-caption-overlay": platform === "win32" ? "true" : "false",
    "data-window-material": mica ? "mica" : "solid",
  };
}
