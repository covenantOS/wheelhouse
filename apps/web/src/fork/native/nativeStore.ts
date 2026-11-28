import type { NativeErrorCode, NativeLaunchEntry, NativeWindow } from "@t3tools/contracts";

import { areaClient } from "../history/areaClient";

export interface NativeUiState {
  readonly windows: ReadonlyArray<NativeWindow>;
  readonly leases: ReadonlySet<string>;
  readonly entries: ReadonlyArray<NativeLaunchEntry>;
  readonly lastRefusal: { readonly window: string | null; readonly code: NativeErrorCode } | null;
}

const EMPTY: NativeUiState = { windows: [], leases: new Set(), entries: [], lastRefusal: null };

let state: NativeUiState = EMPTY;
let unlisten: Array<() => void> = [];
const listeners = new Set<() => void>();

const publish = (next: NativeUiState): void => {
  state = next;
  for (const listener of listeners) listener();
};

export const refreshNative = async (): Promise<void> => {
  const [windows, entries] = await Promise.all([
    areaClient.invoke<ReadonlyArray<NativeWindow>>("native", "windows"),
    areaClient.invoke<ReadonlyArray<NativeLaunchEntry>>("native", "launchList"),
  ]);
  publish({ ...state, windows: windows ?? [], entries: entries ?? state.entries });
};

export const saveNativeEntries = async (
  entries: ReadonlyArray<NativeLaunchEntry>,
): Promise<void> => {
  publish({ ...state, entries });
  await areaClient.invoke("native", "updateLaunchList", entries);
};

/** Take over one leased window, as its ring chip does. */
export const takeOverNativeWindow = async (window: string): Promise<void> => {
  await areaClient.invoke("native", "release", { window });
};

/** End every native lease and stop the worker, as Stop on a ring chip does. */
export const stopNative = async (): Promise<void> => {
  await areaClient.invoke("native", "stop");
};

export const subscribeNative = (listener: () => void): (() => void) => {
  listeners.add(listener);
  if (listeners.size === 1) {
    unlisten = [
      areaClient.on("native", "windowLeaseChanged", (payload) => {
        const { window, leased } = payload as { window: string; leased: boolean };
        const leases = new Set(state.leases);
        if (leased) leases.add(window);
        else leases.delete(window);
        publish({ ...state, leases });
      }),
      areaClient.on("native", "refusal", (payload) => {
        publish({ ...state, lastRefusal: payload as NativeUiState["lastRefusal"] });
      }),
    ];
    void refreshNative();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      for (const stop of unlisten) stop();
      unlisten = [];
    }
  };
};

export const nativeSnapshot = (): NativeUiState => state;

export const resetNativeStore = (): void => {
  state = EMPTY;
};
