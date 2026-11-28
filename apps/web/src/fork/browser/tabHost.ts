/* oxlint-disable shadcn/no-unknown-classes -- Hosted surface geometry is defined in browserShell.css. */
import {
  FILL_PREVIEW_VIEWPORT,
  type BrowserItemId,
  type PreviewTabId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { createContext, createElement, use, type ReactNode } from "react";

import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import type { BrowserSurfaceMotion } from "~/browser/browserSurfaceStore";
import { HostedBrowserWebview } from "~/browser/HostedBrowserWebview";
import { previewBridge } from "~/components/preview/previewBridge";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";

export interface BrowserGuestDescriptor {
  readonly itemId: BrowserItemId;
  readonly tabId: PreviewTabId;
  readonly initialUrl: string | null;
  readonly profileId: string;
  readonly partitionOverride?: string;
}

export interface BrowserGuestRenderProps extends BrowserGuestDescriptor {
  readonly windowId: string;
}

export type BrowserGuestRenderer = (props: BrowserGuestRenderProps) => ReactNode;

function ShellBrowserGuest({
  tabId,
  initialUrl,
  profileId,
  partitionOverride,
}: BrowserGuestDescriptor) {
  const environmentId = usePrimaryEnvironmentId();
  if (environmentId === null) return null;
  const threadRef: ScopedThreadRef = {
    environmentId,
    threadId: "slp-browser-shell" as ThreadId,
  };
  return createElement(HostedBrowserWebview, {
    threadRef,
    tabId,
    runtimeTabId: tabId,
    initialUrl,
    viewport: FILL_PREVIEW_VIEWPORT,
    pictureInPicture: false,
    profileId,
    ...(partitionOverride !== undefined ? { partitionOverride } : {}),
    zoomFactor: 1,
    shellHosted: true,
  });
}

const defaultGuestRenderer: BrowserGuestRenderer = (descriptor) =>
  createElement(ShellBrowserGuest, descriptor);

const GuestContext = createContext<ReadonlyMap<BrowserItemId, PreviewTabId>>(new Map());

export function TabHost(props: {
  readonly windowId: string;
  readonly guests: readonly BrowserGuestDescriptor[];
  readonly children: ReactNode;
  readonly renderGuest?: BrowserGuestRenderer;
}) {
  const { windowId, guests, children, renderGuest = defaultGuestRenderer } = props;
  const guestIds = new Map(guests.map((guest) => [guest.itemId, guest.tabId]));
  return createElement(
    GuestContext,
    { value: guestIds },
    createElement(
      "div",
      { className: "slp-tab-host", "data-slp-tab-host": windowId },
      guests
        .toSorted((left, right) => left.tabId.localeCompare(right.tabId))
        .map((guest) =>
          createElement(
            "div",
            { key: guest.tabId, className: "contents", "data-hosted-guest": guest.tabId },
            renderGuest({ ...guest, windowId }),
          ),
        ),
      children,
    ),
  );
}

export function TabSurface(props: {
  readonly itemId: BrowserItemId;
  readonly visible: boolean;
  readonly className?: string;
  readonly cornerRadius?: number;
  readonly zIndex?: number;
  /** Transform, clip and opacity applied to the guest so Peek, split and sidebar motion moves the page. */
  readonly motion?: BrowserSurfaceMotion;
}) {
  const { itemId, visible, className, cornerRadius = 0, zIndex = 30, motion } = props;
  const tabId = use(GuestContext).get(itemId);
  if (!tabId) {
    return createElement("div", {
      className: cn("slp-surface-placeholder", className),
      "aria-label": "Waking tab",
      "aria-hidden": !visible,
    });
  }
  return createElement(BrowserSurfaceSlot, {
    tabId,
    visible,
    cornerRadius,
    zIndex,
    ...(className !== undefined ? { className } : {}),
    ...(motion !== undefined ? { motion } : {}),
  });
}

export async function navigateBrowserTab(tabId: PreviewTabId, url: string): Promise<void> {
  await previewBridge?.navigate(tabId, url);
}

export async function goBackBrowserTab(tabId: PreviewTabId): Promise<void> {
  await previewBridge?.goBack(tabId);
}

export async function goForwardBrowserTab(tabId: PreviewTabId): Promise<void> {
  await previewBridge?.goForward(tabId);
}

export async function refreshBrowserTab(tabId: PreviewTabId): Promise<void> {
  await previewBridge?.refresh(tabId);
}
