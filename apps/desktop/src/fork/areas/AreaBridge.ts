import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { WHEELHOUSE_AREA_INVOKE_CHANNEL } from "@t3tools/contracts";
import { ipcMain } from "electron";

import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { make as makeDesktopIpc, type DesktopIpcInvokeEvent } from "../../ipc/DesktopIpc.ts";
import { isBrowserHostMainFrame } from "../windows/BrowserHosts.ts";
import { makeAreaBridge, WheelhouseAreaBridge } from "./areaRegistry.ts";

/** Registers the area invoke channel on an IPC instance trusting the app and browser windows. */
export const layer = Layer.effect(
  WheelhouseAreaBridge,
  Effect.gen(function* () {
    const electronWindow = yield* ElectronWindow;
    const bridge = makeAreaBridge((channel, payload) => electronWindow.sendAll(channel, payload));
    const ipc = makeDesktopIpc(ipcMain, (event: DesktopIpcInvokeEvent) =>
      Effect.map(
        electronWindow.main,
        (main) =>
          (Option.isSome(main) &&
            main.value.webContents.id === event.sender.id &&
            main.value.webContents.mainFrame === event.senderFrame) ||
          isBrowserHostMainFrame(event),
      ),
    );
    yield* ipc.handle({ channel: WHEELHOUSE_AREA_INVOKE_CHANNEL, handler: bridge.dispatch });
    return bridge;
  }),
);
