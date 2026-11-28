import { ipcRenderer } from "electron";

import { makeChannelFanout } from "../bridge/channelFanout.ts";

import type {
  WheelhouseAreaBridge,
  WHEELHOUSE_AREA_CONTRACT_VERSION as ContractVersion,
  WHEELHOUSE_AREA_EVENT_CHANNEL as EventChannel,
  WHEELHOUSE_AREA_INVOKE_CHANNEL as InvokeChannel,
} from "@t3tools/contracts";

const AREA_CONTRACT_VERSION = 1 satisfies typeof ContractVersion;
const AREA_INVOKE_CHANNEL = "slp-browser:area-invoke" satisfies typeof InvokeChannel;
const AREA_EVENT_CHANNEL = "slp-browser:area-event" satisfies typeof EventChannel;

interface AreaEventEnvelope {
  readonly area: string;
  readonly event: string;
  readonly payload: unknown;
}

const isAreaEventEnvelope = (value: unknown): value is AreaEventEnvelope =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { area?: unknown }).area === "string" &&
  typeof (value as { event?: unknown }).event === "string";

/**
 * `desktopBridge.wheelhouseAreas`: the sandboxed preload cannot load contracts at runtime, so the
 * channel names are copied here and type-checked against the contract constants.
 */
export function exposeWheelhouseAreaBridge(): WheelhouseAreaBridge {
  const fanout = makeChannelFanout(ipcRenderer);
  return {
    contractVersion: AREA_CONTRACT_VERSION,
    invoke: (area, method, input) =>
      ipcRenderer.invoke(AREA_INVOKE_CHANNEL, { area, method, input }),
    on: (area, event, listener) =>
      fanout.subscribe(AREA_EVENT_CHANNEL, (message) => {
        if (isAreaEventEnvelope(message) && message.area === area && message.event === event) {
          listener(message.payload);
        }
      }),
  };
}
