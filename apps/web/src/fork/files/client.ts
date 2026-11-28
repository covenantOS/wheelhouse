import { useSyncExternalStore } from "react";

import type { DownloadIntent, DownloadPlacement } from "@t3tools/contracts";

import { areaClient } from "../history/areaClient";
import { pushPlacement } from "./model";

/**
 * The renderer's view of the download sorter. Placements arrive
 * as `files.downloadPlaced` events; a Move is the `files.moveDownload` area call. Both resolve to
 * nothing outside the desktop, so the toast collapses instead of throwing.
 */

const AUTO_DISMISS_MS = 12_000;

let placements: ReadonlyArray<DownloadPlacement> = [];
const listeners = new Set<() => void>();
const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();
let wired = false;

const emit = () => {
  for (const listener of listeners) listener();
};

const armAutoDismiss = (path: string): void => {
  const existing = dismissTimers.get(path);
  if (existing !== undefined) clearTimeout(existing);
  dismissTimers.set(
    path,
    setTimeout(() => dismissPlacement(path), AUTO_DISMISS_MS),
  );
};

export const recordPlacement = (placement: DownloadPlacement): void => {
  placements = pushPlacement(placements, placement);
  armAutoDismiss(placement.path);
  emit();
};

export const dismissPlacement = (path: string): void => {
  const timer = dismissTimers.get(path);
  if (timer !== undefined) {
    clearTimeout(timer);
    dismissTimers.delete(path);
  }
  placements = placements.filter((entry) => entry.path !== path);
  emit();
};

/** Hovering the toast or opening its Move form keeps it on screen until the pointer leaves. */
export const pauseAutoDismiss = (path: string): void => {
  const timer = dismissTimers.get(path);
  if (timer !== undefined) {
    clearTimeout(timer);
    dismissTimers.delete(path);
  }
};

export const resumeAutoDismiss = (path: string): void => {
  if (placements.some((entry) => entry.path === path)) armAutoDismiss(path);
};

const subscribe = (listener: () => void) => {
  if (!wired && areaClient.available) {
    wired = true;
    areaClient.on("files", "downloadPlaced", (payload) =>
      recordPlacement(payload as DownloadPlacement),
    );
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const usePlacements = (): ReadonlyArray<DownloadPlacement> =>
  useSyncExternalStore(subscribe, () => placements);

export const resetPlacementsForTest = (): void => {
  for (const timer of dismissTimers.values()) clearTimeout(timer);
  dismissTimers.clear();
  placements = [];
  wired = false;
  emit();
};

export const moveDownload = async (
  path: string,
  intent: DownloadIntent,
  teach: boolean,
): Promise<DownloadPlacement | null> => {
  const moved = await areaClient.invoke<DownloadPlacement>("files", "moveDownload", {
    path,
    intent,
    teach,
  });
  if (moved === null) return null;
  placements = placements.map((entry) => (entry.path === path ? moved : entry));
  emit();
  return moved;
};

export interface ClientChoice {
  readonly slug: string;
  readonly name: string;
}

export const listClients = async (): Promise<ReadonlyArray<ClientChoice>> =>
  (await areaClient.invoke<ReadonlyArray<ClientChoice>>("files", "clients")) ?? [];

export const revealDownload = async (path: string): Promise<boolean> =>
  (await areaClient.invoke("files", "reveal", { path })) !== null;
