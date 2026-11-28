import { useSyncExternalStore } from "react";

const subscribe = (onChange: () => void) => {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};

const read = () => document.visibilityState === "visible";

/**
 * True while this window is on screen. Wheelhouse loads the T3 window hidden at launch, so work
 * that only matters to someone looking at it (the welcome page's scan of agent session history)
 * waits until the window is shown.
 */
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribe, read, () => true);
}
