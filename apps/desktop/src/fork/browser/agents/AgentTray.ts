import * as Electron from "electron";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export interface AgentTrayState {
  readonly active: boolean;
  readonly driving: boolean;
  readonly count: number;
}

/** A filled circle as a raw BGRA bitmap, for `nativeImage.createFromBitmap`. */
export const dotBitmap = (
  size: number,
  color: { readonly r: number; readonly g: number; readonly b: number },
): Buffer => {
  const bitmap = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  const radius = size / 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x - center, y - center);
      const coverage = Math.max(0, Math.min(1, radius - distance));
      const offset = (y * size + x) * 4;
      const alpha = Math.round(coverage * 255);
      bitmap[offset] = Math.round((color.b * alpha) / 255);
      bitmap[offset + 1] = Math.round((color.g * alpha) / 255);
      bitmap[offset + 2] = Math.round((color.r * alpha) / 255);
      bitmap[offset + 3] = alpha;
    }
  }
  return bitmap;
};

const ACCENT = { r: 0x3b, g: 0x82, b: 0xf6 };
const IDLE = { r: 0x9c, g: 0xa3, b: 0xaf };

const trayLabel = (state: AgentTrayState) =>
  state.count === 1
    ? "1 agent is working in the browser"
    : `${state.count} agents are working in the browser`;

/**
 * The dot that says agents are at work while no window shows them: a tray icon with Stop all,
 * plus a taskbar overlay on Windows and a dock badge on macOS.
 */
export class AgentTray extends Context.Service<
  AgentTray,
  {
    readonly show: (state: AgentTrayState) => void;
    readonly onStopAll: (stop: () => void) => void;
  }
>()("@t3tools/desktop/fork/browser/agents/AgentTray") {}

export const layer = Layer.effect(
  AgentTray,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    let tray: Electron.Tray | null = null;
    let stopAll: () => void = () => {};
    let last = "";
    const image = (driving: boolean) =>
      Electron.nativeImage.createFromBitmap(dotBitmap(16, driving ? ACCENT : IDLE), {
        width: 16,
        height: 16,
      });

    const show = (state: AgentTrayState) => {
      const key = `${state.active}:${state.driving}:${state.count}`;
      if (key === last) return;
      last = key;
      if (!state.active) {
        tray?.destroy();
        tray = null;
      } else {
        tray ??= new Electron.Tray(image(state.driving));
        tray.setImage(image(state.driving));
        tray.setToolTip(trayLabel(state));
        tray.setContextMenu(
          Electron.Menu.buildFromTemplate([
            { label: trayLabel(state), enabled: false },
            { type: "separator" },
            {
              label: "Stop all agents",
              accelerator: platform === "darwin" ? "Cmd+Shift+Backspace" : "Ctrl+Shift+Backspace",
              click: () => stopAll(),
            },
          ]),
        );
      }
      const overlay = state.driving ? image(true) : null;
      for (const window of Electron.BrowserWindow.getAllWindows()) {
        if (window.isDestroyed()) continue;
        if (platform === "win32")
          window.setOverlayIcon(overlay, overlay === null ? "" : trayLabel(state));
      }
      if (platform === "darwin") Electron.app.dock?.setBadge(state.driving ? "•" : "");
    };

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        tray?.destroy();
        tray = null;
      }),
    );

    return AgentTray.of({
      show,
      onStopAll: (stop) => {
        stopAll = stop;
      },
    });
  }),
);
