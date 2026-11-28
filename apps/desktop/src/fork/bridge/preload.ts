import { ipcRenderer } from "electron";

import type { SlpBrowserBridge } from "@t3tools/contracts";

import { makeChannelFanout } from "./channelFanout.ts";
import {
  eventListenerName,
  SLP_BROWSER_CONTRACT_VERSION,
  SLP_BROWSER_EVENT_CHANNELS,
  SLP_BROWSER_INVOKE_CHANNELS,
} from "./channels.ts";

/**
 * The `desktopBridge.slpBrowser` object exposed to shell renderers: one `ipcRenderer.invoke`
 * per contract channel, and one shared `ipcRenderer` listener per event channel.
 */
export function exposeSlpBrowserBridge(): SlpBrowserBridge {
  const bridge: Record<string, unknown> = { contractVersion: SLP_BROWSER_CONTRACT_VERSION };
  const fanout = makeChannelFanout(ipcRenderer);
  for (const [name, channel] of Object.entries(SLP_BROWSER_INVOKE_CHANNELS)) {
    bridge[name] = (input?: unknown) => ipcRenderer.invoke(channel, input);
  }
  for (const [name, channel] of Object.entries(SLP_BROWSER_EVENT_CHANNELS)) {
    bridge[eventListenerName(name)] = (listener: (payload: unknown) => void) =>
      fanout.subscribe(channel, listener);
  }
  return bridge as unknown as SlpBrowserBridge;
}
