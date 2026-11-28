/**
 * The native lease ring and chip in Carbon Copy: a click-through ring around the leased window
 * and a pill with Working, Take over and Stop (Paused or You have control with Hand back while
 * a human has the keyboard). Geometry and HTML are pure, so they are tested on Linux.
 */
import type { NativeBounds } from "@t3tools/contracts";

import { OVERLAY_TITLE_CHIP, OVERLAY_TITLE_RING } from "./types.ts";
import { OVERLAY_TOKENS, overlayRootCss, type OverlayTokens } from "./overlayTheme.ts";

export interface OverlayRects {
  readonly ring: { x: number; y: number; width: number; height: number };
  readonly chip: { x: number; y: number; width: number; height: number };
}

const CHIP_WIDTH = 320;
const CHIP_HEIGHT = 40;
const RING_PAD = 3;
const CHIP_GAP = 4;

export const overlayGeometry = (bounds: NativeBounds): OverlayRects => {
  const above = bounds.y - CHIP_HEIGHT - RING_PAD - CHIP_GAP;
  return {
    ring: {
      x: bounds.x - RING_PAD,
      y: bounds.y - RING_PAD,
      width: bounds.width + RING_PAD * 2,
      height: bounds.height + RING_PAD * 2,
    },
    chip: {
      x: bounds.x + bounds.width - CHIP_WIDTH,
      y: above >= 0 ? above : bounds.y + bounds.height + RING_PAD + CHIP_GAP,
      width: CHIP_WIDTH,
      height: CHIP_HEIGHT,
    },
  };
};

export type LeaseChipState = "working" | "paused" | "human";

export const chipLabel = (state: LeaseChipState): string =>
  state === "working" ? "Working" : state === "paused" ? "Paused" : "You have control";

const FONT = `"Segoe UI Variable Text","Segoe UI Variable","Segoe UI",system-ui,sans-serif`;
const EASE_OUT = "cubic-bezier(0.23,1,0.32,1)";

const accentOf = (state: LeaseChipState): "carbon" | "canary" =>
  state === "working" ? "carbon" : "canary";

const rootVars = (tokens: OverlayTokens, state: LeaseChipState): string =>
  `${overlayRootCss(tokens)};--ring:var(--wh-${accentOf(state)});--ring-glow:${
    state === "working" ? tokens.carbonGlow : "oklch(from var(--wh-canary) l c h / 0.45)"
  }`;

export const ringHtml = (tokens: OverlayTokens, state: LeaseChipState, animate: boolean): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>
:root{${rootVars(tokens, state)}}
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
.ring{box-sizing:border-box;width:100vw;height:100vh;border:2px solid var(--ring);border-radius:10px;
box-shadow:inset 0 0 0 1px oklch(from var(--ring) l c h / 0.35),inset 0 0 28px -8px var(--ring-glow);
animation:${animate ? `draw 420ms ${EASE_OUT} both` : "none"}}
@keyframes draw{from{clip-path:inset(0 100% 100% 0 round 10px)}to{clip-path:inset(0 0 0 0 round 10px)}}
@media (prefers-reduced-motion:reduce){.ring{animation:none}}
</style></head><body><div class="ring"></div></body></html>`;

export const chipHtml = (
  tokens: OverlayTokens,
  state: LeaseChipState,
  animate: boolean,
): string => {
  const buttons =
    state === "working"
      ? `<button data-a="takeover">Take over</button><button data-a="stop" class="stop">Stop</button>`
      : `<button data-a="handback">Hand back</button><button data-a="stop" class="stop">Stop</button>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
:root{${rootVars(tokens, state)}}
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
body{display:flex;align-items:center;justify-content:flex-end;font:12px/1.38 ${FONT};color:var(--wh-ink)}
.pill{display:flex;align-items:center;gap:8px;height:32px;padding:0 4px 0 10px;border-radius:999px;
background:var(--wh-sheet);box-shadow:0 0 0 1px ${state === "working" ? "var(--wh-press)" : "oklch(from var(--wh-canary) l c h / 0.6)"},0 2px 8px oklch(0 0 0 / 0.18);
white-space:nowrap;animation:${animate ? `in 260ms ${EASE_OUT} both` : "none"}}
@keyframes in{from{opacity:0;transform:translateY(-6px) scale(.97)}}
.mark{width:10px;height:10px;flex:none;border-radius:3px;background:var(--ring);transform:rotate(45deg)}
.status{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
button{height:24px;padding:0 10px;border:0;border-radius:999px;background:var(--wh-hover);color:var(--wh-ink);
font:inherit;font-weight:500;cursor:pointer;transition:background-color 120ms ease,transform 120ms ${EASE_OUT}}
button:hover{background:var(--wh-press)}
button:active{transform:scale(.97)}
button.stop{background:var(--wh-stamp-red);color:oklch(0.99 0 0)}
@media (prefers-reduced-motion:reduce){.pill{animation:none}button{transition:none}}
</style></head><body><div class="pill"><span class="mark"></span><span class="status">${chipLabel(state)}</span>${buttons}</div>
<script>
for (const b of document.querySelectorAll("button[data-a]"))
  b.addEventListener("click", () => window.whChip && window.whChip.send(b.dataset.a));
</script></body></html>`;
};

export interface LeaseOverlayApi {
  readonly setBounds: (bounds: NativeBounds) => void;
  readonly setState: (state: LeaseChipState) => void;
  readonly close: () => void;
  readonly visible: () => boolean;
}

interface OverlayWindow {
  setBounds(b: { x: number; y: number; width: number; height: number }): void;
  loadURL(url: string): Promise<void>;
  setIgnoreMouseEvents(ignore: boolean, options?: { forward?: boolean }): void;
  setAlwaysOnTop(flag: boolean, level?: string): void;
  isDestroyed(): boolean;
  destroy(): void;
  webContents: { id: number };
  showInactive(): void;
}

export interface ElectronLike {
  BrowserWindow: new (options: Record<string, unknown>) => OverlayWindow;
  ipcMain: { on(channel: string, listener: (event: unknown, arg: unknown) => void): void };
}

export type ChipAction = "takeover" | "handback" | "stop";

const CHIP_CHANNEL = "wh-native-chip";

const dataUrl = (html: string): string =>
  `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

const chipListeners = new Map<number, (action: ChipAction) => void>();
let chipChannelBound = false;

const bindChipChannel = (ipc: ElectronLike["ipcMain"]): void => {
  if (chipChannelBound) return;
  chipChannelBound = true;
  ipc.on(CHIP_CHANNEL, (event, action) => {
    const sender = (event as { sender?: { id?: number } }).sender;
    const listener = sender?.id === undefined ? undefined : chipListeners.get(sender.id);
    if (
      listener !== undefined &&
      (action === "takeover" || action === "handback" || action === "stop")
    )
      listener(action);
  });
};

const overlayWindowOptions = (
  rect: OverlayRects["ring"],
  title: string,
  extra: Record<string, unknown>,
): Record<string, unknown> => ({
  ...rect,
  title,
  show: false,
  frame: false,
  transparent: true,
  focusable: false,
  skipTaskbar: true,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  hasShadow: false,
  ...extra,
});

export const createLeaseOverlay = (
  electron: ElectronLike,
  preloadPath: string,
  isDark: () => boolean,
  onAction: (action: ChipAction) => void,
): LeaseOverlayApi => {
  let ring: OverlayWindow | null = null;
  let chip: OverlayWindow | null = null;
  let state: LeaseChipState = "working";
  let drawn = false;

  const tokens = () => OVERLAY_TOKENS[isDark() ? "dark" : "light"];

  const paint = (animate: boolean) => {
    if (ring !== null && !ring.isDestroyed())
      void ring.loadURL(dataUrl(ringHtml(tokens(), state, animate)));
    if (chip !== null && !chip.isDestroyed())
      void chip.loadURL(dataUrl(chipHtml(tokens(), state, animate)));
  };

  const build = (bounds: NativeBounds) => {
    const geo = overlayGeometry(bounds);
    bindChipChannel(electron.ipcMain);
    ring = new electron.BrowserWindow(
      overlayWindowOptions(geo.ring, OVERLAY_TITLE_RING, {
        webPreferences: { contextIsolation: true, nodeIntegration: false },
      }),
    );
    ring.setAlwaysOnTop(true, "screen-saver");
    ring.setIgnoreMouseEvents(true, { forward: true });
    chip = new electron.BrowserWindow(
      overlayWindowOptions(geo.chip, OVERLAY_TITLE_CHIP, {
        alwaysOnTop: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, preload: preloadPath },
      }),
    );
    chip.setAlwaysOnTop(true, "screen-saver");
    chipListeners.set(chip.webContents.id, onAction);
    paint(!drawn);
    drawn = true;
    ring.showInactive();
    chip.showInactive();
  };

  const destroyWindows = () => {
    if (chip !== null) {
      chipListeners.delete(chip.webContents.id);
      if (!chip.isDestroyed()) chip.destroy();
    }
    if (ring !== null && !ring.isDestroyed()) ring.destroy();
    ring = null;
    chip = null;
  };

  return {
    setBounds(bounds) {
      if (ring === null || ring.isDestroyed() || chip === null || chip.isDestroyed()) {
        destroyWindows();
        build(bounds);
        return;
      }
      const geo = overlayGeometry(bounds);
      ring.setBounds(geo.ring);
      chip.setBounds(geo.chip);
    },
    setState(next) {
      if (next === state) return;
      state = next;
      paint(false);
    },
    close: destroyWindows,
    visible: () => ring !== null,
  };
};
