import { useSyncExternalStore } from "react";

import type { FanoutJob } from "./fanoutModel";

export interface FanoutState {
  readonly jobs: ReadonlyArray<FanoutJob>;
  readonly open: boolean;
  readonly nowMs: number;
}

const listeners = new Set<() => void>();
let state: FanoutState = { jobs: [], open: false, nowMs: 0 };

const emit = () => {
  for (const listener of listeners) listener();
};

const set = (next: Partial<FanoutState>) => {
  state = { ...state, ...next };
  emit();
};

/** The strip owns the mission feed connection; it publishes the jobs here for the panel's board. */
export const publishFanoutJobs = (jobs: ReadonlyArray<FanoutJob>, nowMs: number) =>
  set({ jobs, nowMs, open: jobs.length === 0 ? false : state.open });
export const setFanoutOpen = (open: boolean) => set({ open });
export const toggleFanoutOpen = () => set({ open: !state.open });
export const resetFanoutStore = () => {
  state = { jobs: [], open: false, nowMs: 0 };
  emit();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useFanoutState = (): FanoutState =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
