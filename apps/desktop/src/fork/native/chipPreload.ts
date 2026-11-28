// @effect-diagnostics globalTimers:off - a sandboxed preload runs in the overlay page, outside any Effect runtime.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("whChip", {
  send: (action: string) => ipcRenderer.send("wh-native-chip", action),
});
