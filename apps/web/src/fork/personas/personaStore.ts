import { useSyncExternalStore } from "react";

const STORAGE_KEY = "wheelhouse.persona";
export const DEFAULT_PERSONA = "default";

const listeners = new Set<() => void>();

const read = (): string => {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? DEFAULT_PERSONA;
  } catch {
    return DEFAULT_PERSONA;
  }
};

let current = read();

export function getActivePersona(): string {
  return current;
}

/** The persona the next agent task starts as. Remembered per browser profile, never per tab. */
export function setActivePersona(id: string): void {
  current = id;
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    /* storage can be blocked; the choice then lasts until the window closes */
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useActivePersona(): string {
  return useSyncExternalStore(subscribe, getActivePersona, () => DEFAULT_PERSONA);
}
