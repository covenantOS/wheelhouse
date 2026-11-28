import * as Electron from "electron";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AgentTray, dotBitmap, type AgentTrayState } from "../browser/agents/AgentTray.ts";
import { SlpBrowserWindows } from "./BrowserWindows.ts";

interface BrowserTrayActions {
  readonly openBrowserWindow: () => void;
  readonly openLittleWindow: () => void;
  readonly stopAll: () => void;
}

const ACCENT = { r: 0x3b, g: 0x82, b: 0xf6 };
const IDLE = { r: 0x9c, g: 0xa3, b: 0xaf };

const trayLabel = (state: AgentTrayState) =>
  state.count === 0
    ? "Wheelhouse"
    : state.count === 1
      ? "1 agent is working in the browser"
      : `${state.count} agents are working in the browser`;

export const browserTrayTemplate = (
  state: AgentTrayState,
  actions: BrowserTrayActions,
  platform: NodeJS.Platform,
): Electron.MenuItemConstructorOptions[] => [
  { label: trayLabel(state), enabled: false },
  { type: "separator" },
  {
    label: "New Browser Window",
    accelerator: "CmdOrCtrl+Shift+N",
    click: actions.openBrowserWindow,
  },
  {
    label: "New Little Arc Window",
    accelerator: "CmdOrCtrl+Alt+N",
    click: actions.openLittleWindow,
  },
  { type: "separator" },
  {
    label: "Stop all agents",
    accelerator: platform === "darwin" ? "Cmd+Shift+Backspace" : "Ctrl+Shift+Backspace",
    click: actions.stopAll,
  },
];

export const layer = Layer.effect(
  AgentTray,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    const windows = yield* SlpBrowserWindows;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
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
      tray ??= new Electron.Tray(image(false));
      tray.setImage(image(state.driving));
      tray.setToolTip(trayLabel(state));
      tray.setContextMenu(
        Electron.Menu.buildFromTemplate(
          browserTrayTemplate(
            state,
            {
              openBrowserWindow: () =>
                runFork(windows.openBrowserWindow({}).pipe(Effect.asVoid, Effect.ignore)),
              openLittleWindow: () =>
                runFork(windows.openLittleWindow({}).pipe(Effect.asVoid, Effect.ignore)),
              stopAll: () => stopAll(),
            },
            platform,
          ),
        ),
      );
      const overlay = state.driving ? image(true) : null;
      for (const window of Electron.BrowserWindow.getAllWindows()) {
        if (window.isDestroyed()) continue;
        if (platform === "win32") {
          window.setOverlayIcon(overlay, overlay === null ? "" : trayLabel(state));
        }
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
