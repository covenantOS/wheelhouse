import type { BrowserItem, BrowserItemId, BrowserWindowId } from "@t3tools/contracts";
import { Fragment, type ComponentType, type ReactNode } from "react";

import type { CommandBarProvider } from "./browser/commandBar/providers";

export interface ForkSlotProps {
  readonly windowId: BrowserWindowId;
}

export interface ForkItemSlotProps extends ForkSlotProps {
  readonly itemId: BrowserItemId;
}

export interface ForkFolderRowsProps extends ForkSlotProps {
  readonly folder: BrowserItem;
}

/** What one wave 2 lane adds to browser windows. Every field is optional. */
export interface ForkShellContribution {
  /** The lane folder name; unique across contributions. */
  readonly id: string;
  readonly appsRail?: ComponentType<ForkSlotProps>;
  readonly statusStrip?: ComponentType<ForkSlotProps>;
  readonly rightDock?: ComponentType<ForkSlotProps>;
  readonly panelTop?: ComponentType<ForkSlotProps>;
  readonly toolbar?: ComponentType<ForkSlotProps>;
  readonly pageOverlay?: ComponentType<ForkItemSlotProps>;
  /** Provider rows drawn inside an expanded sidebar folder, without materializing store items. */
  readonly folderRows?: ComponentType<ForkFolderRowsProps>;
  readonly commandProviders?: ReadonlyArray<CommandBarProvider>;
}

export type ForkWindowSlot = "appsRail" | "statusStrip" | "rightDock" | "panelTop" | "toolbar";

/** Renders every lane's component for one slot, in contribution order. */
export function renderForkSlot(
  contributions: ReadonlyArray<ForkShellContribution>,
  slot: ForkWindowSlot,
  props: ForkSlotProps,
): ReactNode {
  return contributions.map((contribution) => {
    const Component = contribution[slot];
    return Component === undefined ? null : (
      <Fragment key={`${slot}-${contribution.id}`}>
        <Component {...props} />
      </Fragment>
    );
  });
}

export function renderForkPageOverlays(
  contributions: ReadonlyArray<ForkShellContribution>,
  props: ForkItemSlotProps,
): ReactNode {
  return contributions.map((contribution) => {
    const Component = contribution.pageOverlay;
    return Component === undefined ? null : (
      <Component key={`overlay-${contribution.id}`} {...props} />
    );
  });
}

export function renderForkFolderRows(
  contributions: ReadonlyArray<ForkShellContribution>,
  props: ForkFolderRowsProps,
): ReactNode {
  return contributions.map((contribution) => {
    const Component = contribution.folderRows;
    return Component === undefined ? null : (
      <Component key={`folder-rows-${contribution.id}`} {...props} />
    );
  });
}

export function forkCommandProviders(
  contributions: ReadonlyArray<ForkShellContribution>,
): ReadonlyArray<CommandBarProvider> {
  return contributions.flatMap((contribution) => contribution.commandProviders ?? []);
}
