import type { IpcRenderer, IpcRendererEvent } from "electron";

type Receiver = (payload: unknown) => void;

export interface ChannelFanout {
  readonly subscribe: (channel: string, receiver: Receiver) => () => void;
  readonly receiverCount: (channel: string) => number;
}

/**
 * One `ipcRenderer` listener per channel, shared by every subscriber in the renderer, so a window
 * with many panels never trips Node's MaxListenersExceededWarning. The listener is removed when
 * the last subscriber leaves.
 */
export function makeChannelFanout(ipc: Pick<IpcRenderer, "on" | "removeListener">): ChannelFanout {
  const receivers = new Map<string, Set<Receiver>>();
  const forwarders = new Map<string, (event: IpcRendererEvent, payload: unknown) => void>();
  return {
    subscribe: (channel, receiver) => {
      let set = receivers.get(channel);
      if (set === undefined) {
        const created = new Set<Receiver>();
        set = created;
        receivers.set(channel, created);
        const forward = (_event: IpcRendererEvent, payload: unknown) => {
          for (const each of created) each(payload);
        };
        forwarders.set(channel, forward);
        ipc.on(channel, forward);
      }
      const entry: Receiver = (payload) => receiver(payload);
      set.add(entry);
      return () => {
        const current = receivers.get(channel);
        if (current === undefined || !current.delete(entry) || current.size > 0) return;
        receivers.delete(channel);
        const forward = forwarders.get(channel);
        forwarders.delete(channel);
        if (forward !== undefined) ipc.removeListener(channel, forward);
      };
    },
    receiverCount: (channel) => receivers.get(channel)?.size ?? 0,
  };
}
