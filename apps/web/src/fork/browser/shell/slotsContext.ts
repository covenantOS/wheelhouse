import type { BrowserItem, BrowserItemId } from "@t3tools/contracts";
import { createContext, use, type ReactNode } from "react";

/** Per-item slots the route fills: agent badges on sidebar rows and rings over visible pages. */
export interface BrowserShellItemSlots {
  readonly tabBadge?: (itemId: BrowserItemId) => ReactNode;
  readonly pageOverlay?: (itemId: BrowserItemId) => ReactNode;
  /** Rows a lane draws inside an expanded folder, after its pinned children. */
  readonly folderRows?: (folder: BrowserItem) => ReactNode;
}

const ShellItemSlotsContext = createContext<BrowserShellItemSlots>({});

export const ShellItemSlotsProvider = ShellItemSlotsContext.Provider;

export function useShellItemSlots(): BrowserShellItemSlots {
  return use(ShellItemSlotsContext);
}
