/* oxlint-disable shadcn/no-unknown-classes -- Browser shell layout is defined in browserShell.css. */
import type {
  BrowserItem,
  BrowserItemId,
  BrowserOpenRequest,
  BrowserShellCommand,
  BrowserStoreEvent,
  BrowserStoreSnapshot,
  BrowserWindowId,
  SearchEngine,
  SpaceId,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { browserShortcutFor } from "@t3tools/contracts";
import { isWheelhouseGhostPartition } from "@t3tools/shared/keystonePolicy";
import {
  useEffect,
  useLayoutEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { BrowserCommandBar } from "../commandBar/CommandBar";
import { type CommandBarMode, type CommandBarResult } from "../commandBar/ranking";
import { navigateBrowserTab, TabHost, TabSurface, type BrowserGuestDescriptor } from "../tabHost";
import { Button } from "~/components/ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isMacPlatform } from "~/lib/utils";
import { prefersReducedMotion, springEasing } from "../../design/motion";
import {
  animateElement,
  peekExpandPlan,
  sidebarSlidePlan,
  useSurfaceMotion,
} from "../../design/surfaceMotion";

import { AddressBar, SidebarToolbar } from "./AddressBar";
import { PeekOverlay } from "./PeekOverlay";
import { Sidebar } from "./Sidebar";
import { SplitView } from "./SplitView";
import {
  AgentIndicatorsMount,
  AgentPanelMount,
  DockToggle,
  RightDockMount,
  StatusStripMount,
} from "./mountPoints";
import { ShellItemSlotsProvider, type BrowserShellItemSlots } from "./slotsContext";
import { applyBrowserStoreEvent } from "./store";
import { detectShellPlatform, FRAME_CHROME_TOKENS, useWindowChrome } from "./windowChrome";
import {
  SLP_BROWSER_ASK_AGENT_EVENT,
  itemById,
  itemDisplayTitle,
  spaceById,
  windowById,
  type AskAgentEventDetail,
  type BrowserShellProps,
} from "./types";

interface CommandIntent {
  readonly key: number;
  readonly mode: CommandBarMode;
  readonly query: string;
}

interface PeekState {
  readonly itemId: BrowserItemId;
  readonly previousItemId: BrowserItemId | null;
  readonly closing?: boolean;
}

interface SplitReveal {
  readonly itemId: BrowserItemId;
}

const SPACE_TRANSITION_TIMEOUT_MS = 400;

function startSpaceTransition(direction: 1 | -1, update: () => Promise<void>) {
  const root = document.documentElement;
  if (typeof document.startViewTransition !== "function" || prefersReducedMotion()) {
    void update();
    return;
  }
  root.dataset.whSwipe = direction > 0 ? "next" : "previous";
  const transition = document.startViewTransition(update);
  void transition.finished.finally(() => {
    delete root.dataset.whSwipe;
  });
}

export function BrowserShell(props: BrowserShellProps) {
  const bridge =
    props.bridge ?? (typeof window === "undefined" ? undefined : window.desktopBridge?.slpBrowser);
  if (!bridge) return <DesktopBridgeRequired />;
  return <ConnectedBrowserShell {...props} bridge={bridge} />;
}

function ConnectedBrowserShell(props: BrowserShellProps & { readonly bridge: SlpBrowserBridge }) {
  const { bridge, windowId, slots, guestRenderer } = props;
  const [snapshot, setSnapshot] = useState<BrowserStoreSnapshot | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [commandIntent, setCommandIntent] = useState<CommandIntent | null>(null);
  const [searchEngine, setSearchEngine] = useState<SearchEngine>("google");
  const [commandOrigin, setCommandOrigin] = useState<DOMRect | null>(null);
  const [peek, setPeek] = useState<PeekState | null>(null);
  const [splitReveal, setSplitReveal] = useState<SplitReveal | null>(null);
  const [sidebarLeaving, setSidebarLeaving] = useState(false);
  const [dockOpen, setDockOpenState] = useState(() => readDockOpen(windowId));
  const setDockOpen = useStableCallback((open: boolean) => {
    setDockOpenState(open);
    writeDockOpen(windowId, open);
  });
  const mainMotion = useSurfaceMotion();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const spaceWaiters = useRef<{ spaceId: SpaceId; resolve: () => void }[]>([]);
  const snapshotRef = useRef(snapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps bridge event listeners on the latest committed snapshot
  useLayoutEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);
  const commandKey = useRef(0);
  const windowNow = snapshot ? windowById(snapshot, windowId) : null;
  const shownSpaceId = windowNow?.activeSpaceId ?? null;
  const sidebarCollapsedNow = windowNow?.sidebarCollapsed ?? null;
  const sidebarWidthNow = windowNow?.sidebarWidth ?? 240;
  const spaceColorNow =
    snapshot === null
      ? null
      : ((spaceById(snapshot, shownSpaceId) ?? snapshot.spaces[0])?.color ?? null);
  const chromeAttributes = useWindowChrome({
    bridge,
    windowId,
    platform: props.platform ?? detectShellPlatform(navigator.platform),
    rootRef: shellRef,
    tokens: FRAME_CHROME_TOKENS,
    ready: snapshot !== null,
    colorKey: spaceColorNow,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases a space view transition once the new space is committed to the DOM
  useLayoutEffect(() => {
    if (shownSpaceId === null) return;
    spaceWaiters.current = spaceWaiters.current.filter((waiter) => {
      if (waiter.spaceId !== shownSpaceId) return true;
      waiter.resolve();
      return false;
    });
  }, [shownSpaceId]);

  const previousCollapsed = useRef<boolean | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- slides the sidebar, the card and the leased page together when the window's sidebar setting changes
  useLayoutEffect(() => {
    const before = previousCollapsed.current;
    previousCollapsed.current = sidebarCollapsedNow;
    if (before === null || sidebarCollapsedNow === null || before === sidebarCollapsedNow) return;
    const shell = shellRef.current;
    if (!shell || prefersReducedMotion()) return;
    const offset = sidebarCollapsedNow ? sidebarWidthNow : -sidebarWidthNow;
    const timing = springEasing("sidebar");
    const slide: Keyframe[] = [
      { transform: `translateX(${offset}px)` },
      { transform: "translateX(0px)" },
    ];
    mainMotion.play(sidebarSlidePlan(offset));
    const main = shell.querySelector(".slp-browser-main");
    main?.animate(slide, {
      duration: timing.durationMs,
      easing: timing.easing,
      pseudoElement: "::before",
    });
    for (const element of shell.querySelectorAll(
      ".slp-browser-main > :not(.slp-content-area), .slp-content-area > :not(.slp-main-surface):not(.slp-split-view), .slp-split-toolbar, .slp-split-pane-title",
    ))
      animateElement(element, slide, timing);
    const sidebar = shell.querySelector(".slp-sidebar");
    if (sidebarCollapsedNow) {
      const leaving = sidebar?.animate(
        [{ transform: "translateX(0)" }, { transform: "translateX(-100%)" }],
        { duration: timing.durationMs, easing: timing.easing, fill: "forwards" },
      );
      if (leaving)
        void leaving.finished.then(
          () => setSidebarLeaving(false),
          () => setSidebarLeaving(false),
        );
    } else {
      animateElement(
        sidebar,
        [{ transform: "translateX(-100%)" }, { transform: "translateX(0)" }],
        timing,
      );
    }
  }, [sidebarCollapsedNow, sidebarWidthNow, mainMotion]);

  const refresh = useEffectEvent(async () => {
    try {
      const next = await bridge.getSnapshot();
      snapshotRef.current = next;
      setSnapshot(next);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error : new Error(String(error)));
    }
  });

  const reportError = useStableCallback((error: unknown) => {
    setActionError(error instanceof Error ? error.message : String(error));
  });

  const openCommand = useEffectEvent(
    (mode: CommandBarMode, query = "", origin: DOMRect | null = null) => {
      void bridge
        .getSettings()
        .then((settings) => setSearchEngine(settings.defaultSearchEngine))
        .catch(() => undefined);
      commandKey.current += 1;
      setCommandOrigin(origin);
      setCommandIntent({ key: commandKey.current, mode, query });
      setPeek(null);
    },
  );

  const activateItem = useEffectEvent(async (itemId: BrowserItemId) => {
    try {
      await bridge.activateItem({ windowId, itemId });
    } catch (error) {
      reportError(error);
    }
  });

  const activateSpace = useEffectEvent(async (spaceId: SpaceId) => {
    try {
      await bridge.activateSpace({ windowId, spaceId });
    } catch (error) {
      reportError(error);
    }
  });

  const spaceShown = (spaceId: SpaceId) =>
    new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, SPACE_TRANSITION_TIMEOUT_MS);
      spaceWaiters.current.push({
        spaceId,
        resolve: () => {
          window.clearTimeout(timer);
          resolve();
        },
      });
    });

  const slideToSpace = useEffectEvent((spaceId: SpaceId) => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    if (!current || !browserWindow || browserWindow.activeSpaceId === spaceId) return;
    const order: readonly SpaceId[] = current.spaces
      .toSorted((a, b) => a.position - b.position)
      .map((space) => space.id);
    const from =
      browserWindow.activeSpaceId === null ? -1 : order.indexOf(browserWindow.activeSpaceId);
    const direction = order.indexOf(spaceId) >= from ? 1 : -1;
    startSpaceTransition(direction, async () => {
      const shown = spaceShown(spaceId);
      await activateSpace(spaceId);
      await shown;
    });
  });

  const swipeSpace = useEffectEvent((direction: 1 | -1) => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    if (!current || !browserWindow) return;
    const order = current.spaces.toSorted((a, b) => a.position - b.position);
    const index = order.findIndex((space) => space.id === browserWindow.activeSpaceId);
    const next = order[index + direction];
    if (next) slideToSpace(next.id);
  });

  const createTab = useEffectEvent(async (url = "about:blank", title = "New tab") => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    const spaceId =
      browserWindow?.activeSpaceId ??
      current?.spaces.toSorted((a, b) => a.position - b.position)[0]?.id;
    if (!spaceId) return null;
    try {
      return await bridge.createItem({
        kind: "today",
        spaceId,
        url,
        title,
        activateInWindowId: windowId,
      });
    } catch (error) {
      reportError(error);
      return null;
    }
  });

  const openPeek = useEffectEvent(async (request: BrowserOpenRequest) => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    if (!browserWindow?.activeSpaceId) return;
    try {
      const previousItemId = browserWindow.activeItemId;
      const item = await bridge.createItem({
        kind: "today",
        spaceId: browserWindow.activeSpaceId,
        url: request.url,
        title: hostForTitle(request.url),
        openerItemId: request.sourceItemId ?? undefined,
        activateInWindowId: windowId,
      });
      setPeek({ itemId: item.id, previousItemId });
    } catch (error) {
      reportError(error);
    }
  });

  const toggleSidebar = useEffectEvent(() => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    if (!browserWindow) return;
    if (!browserWindow.sidebarCollapsed && !prefersReducedMotion()) setSidebarLeaving(true);
    void bridge
      .updateWindow({ windowId, sidebarCollapsed: !browserWindow.sidebarCollapsed })
      .catch(reportError);
  });

  const togglePanel = useEffectEvent(() => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    if (!browserWindow) return;
    if (!browserWindow.panelOpen) setDockOpen(false);
    void bridge.updateWindow({ windowId, panelOpen: !browserWindow.panelOpen }).catch(reportError);
  });

  const closePanel = useEffectEvent(() => {
    void bridge.updateWindow({ windowId, panelOpen: false }).catch(reportError);
  });

  const toggleDock = useEffectEvent(() => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    const opening = !(dockOpen && !browserWindow?.panelOpen);
    setDockOpen(opening);
    if (opening && browserWindow?.panelOpen) closePanel();
  });

  const openDock = useEffectEvent(() => {
    const current = snapshotRef.current;
    setDockOpen(true);
    if (current && windowById(current, windowId)?.panelOpen) closePanel();
  });

  const expandPeek = useEffectEvent(() => {
    const surface = shellRef.current?.querySelector(".slp-peek-surface")?.getBoundingClientRect();
    const content = shellRef.current?.querySelector(".slp-content-area")?.getBoundingClientRect();
    if (surface && content && !prefersReducedMotion())
      mainMotion.play(
        peekExpandPlan({
          top: surface.top - content.top,
          right: content.right - surface.right,
          bottom: content.bottom - surface.bottom,
          left: surface.left - content.left,
        }),
      );
    setPeek(null);
  });

  const finishPeekClose = useEffectEvent(() => {
    const currentPeek = peek;
    if (!currentPeek) return;
    setPeek(null);
    void (async () => {
      try {
        await bridge.deleteItems({ itemIds: [currentPeek.itemId] });
        if (currentPeek.previousItemId)
          await bridge.activateItem({ windowId, itemId: currentPeek.previousItemId });
      } catch (error) {
        reportError(error);
      }
    })();
  });

  const closePeek = useEffectEvent(() => {
    if (!peek || peek.closing) return;
    if (prefersReducedMotion()) finishPeekClose();
    else setPeek({ ...peek, closing: true });
  });

  const splitWith = useEffectEvent(async (item: BrowserItem) => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    if (!current || !browserWindow?.activeSpaceId) return;
    const baseActiveId = peek?.previousItemId ?? browserWindow.activeItemId;
    const other =
      baseActiveId && baseActiveId !== item.id
        ? itemById(current, baseActiveId)
        : current.items.find(
            (candidate) =>
              candidate.kind === "today" &&
              candidate.spaceId === browserWindow.activeSpaceId &&
              candidate.id !== item.id,
          );
    if (!other) return;
    const existing = current.splits.find((split) => split.paneItemIds.includes(other.id));
    setSplitReveal({ itemId: item.id });
    window.setTimeout(() => setSplitReveal(null), 600);
    try {
      if (existing) {
        if (existing.paneItemIds.includes(item.id) || existing.paneItemIds.length >= 4) return;
        const paneItemIds = [...existing.paneItemIds, item.id];
        await bridge.updateSplit({
          splitId: existing.id,
          paneItemIds,
          ratios: paneItemIds.map(() => 1 / paneItemIds.length),
        });
      } else {
        await bridge.createSplit({
          spaceId: browserWindow.activeSpaceId,
          paneItemIds: [other.id, item.id],
          layout: "row",
        });
      }

      await bridge.activateItem({ windowId, itemId: other.id });
    } catch (error) {
      reportError(error);
    }
  });

  const runShellCommand = useEffectEvent((command: BrowserShellCommand) => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    if (command.startsWith("select-space-")) {
      const space = current?.spaces.toSorted((a, b) => a.position - b.position)[
        Number(command.slice("select-space-".length)) - 1
      ];
      if (space) slideToSpace(space.id);
      return;
    }
    switch (command) {
      case "new-tab":
        openCommand("new-tab");
        break;
      case "open-location":
        openCommand(
          "location",
          current && windowById(current, windowId)?.activeItemId
            ? (itemById(current, windowById(current, windowId)?.activeItemId ?? null)?.url ?? "")
            : "",
        );
        break;
      case "command-bar":
        openCommand("commands");
        break;
      case "close-tab": {
        const active = itemById(
          current as BrowserStoreSnapshot,
          browserWindow?.activeItemId ?? null,
        );
        if (active) void bridge.archiveItems({ itemIds: [active.id] }).catch(reportError);
        break;
      }
      case "reopen-closed-tab":
        void bridge
          .reopenClosedItem({ windowId })
          .then((item) => (item ? bridge.activateItem({ windowId, itemId: item.id }) : undefined))
          .catch(reportError);
        break;
      case "toggle-sidebar":
        toggleSidebar();
        break;
      case "toggle-agent-panel":
        togglePanel();
        break;
      case "next-tab":
        cycleTab(current, windowId, 1, activateItem);
        break;
      case "previous-tab":
        cycleTab(current, windowId, -1, activateItem);
        break;
      case "next-space":
        cycleSpace(current, windowId, 1, activateSpace);
        break;
      case "previous-space":
        cycleSpace(current, windowId, -1, activateSpace);
        break;
      case "copy-url": {
        const active = current && itemById(current, browserWindow?.activeItemId ?? null);
        if (active?.url) void navigator.clipboard.writeText(active.url).catch(reportError);
        break;
      }
      case "peek-close":
        closePeek();
        break;
      case "stop-all-agents":
        void bridge.stopAllAgents().catch(reportError);
        break;
      default:
        break;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads and follows the desktop-owned, revisioned browser store
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- The desktop snapshot arrives asynchronously and replaces the loading state.
    void refresh();
    const unsubscribeStore = bridge.onStoreChanged((event: BrowserStoreEvent) => {
      const current = snapshotRef.current;
      if (current && event.revision !== current.revision + 1) {
        void refresh();
        return;
      }
      setSnapshot((previous) => {
        const next = previous ? applyBrowserStoreEvent(previous, event) : previous;
        snapshotRef.current = next;
        return next;
      });
    });
    const unsubscribeOpen = bridge.onOpenRequest((request) => {
      if (request.windowId !== windowId) return;
      if (request.disposition === "peek") void openPeek(request);
      else if (request.disposition === "little")
        void bridge
          .openLittleWindow({ url: request.url, profileId: request.profileId })
          .catch(reportError);
      else if (request.disposition === "background") {
        const current = snapshotRef.current;
        const spaceId = current && windowById(current, windowId)?.activeSpaceId;
        if (spaceId)
          void bridge
            .createItem({
              kind: "today",
              spaceId,
              url: request.url,
              openerItemId: request.sourceItemId ?? undefined,
            })
            .catch(reportError);
      } else void createTab(request.url, hostForTitle(request.url));
    });
    const unsubscribeShell = bridge.onShellCommand((event) => {
      if (event.windowId === windowId) runShellCommand(event.command);
    });
    return () => {
      unsubscribeStore();
      unsubscribeOpen();
      unsubscribeShell();
    };
  }, [bridge, reportError, windowId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- browser shortcuts arrive at the window even while a guest has focus
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (commandIntent) setCommandIntent(null);
        else if (peek) closePeek();
        else if (!event.defaultPrevented && escapeClosesSide(event.target)) {
          const current = snapshotRef.current;
          const panelOpen = current ? windowById(current, windowId)?.panelOpen === true : false;
          if (panelOpen) closePanel();
          else if (dockOpen) setDockOpen(false);
        }
        return;
      }
      const command =
        event.key === "Backspace" && event.shiftKey && event.ctrlKey && !event.metaKey
          ? "stop-all-agents"
          : browserShortcutFor(
              {
                key: event.key,
                ctrl: event.ctrlKey,
                meta: event.metaKey,
                alt: event.altKey,
                shift: event.shiftKey,
              },
              isMacPlatform(navigator.platform),
            );
      if (command === null) return;
      event.preventDefault();
      runShellCommand(command);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandIntent, peek, dockOpen, setDockOpen, windowId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- docking an app from the rail or a tile opens the dock it lands in
  useEffect(() => {
    const onDock = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly windowId?: string }>).detail;
      if (detail?.windowId === undefined || detail.windowId === windowId) openDock();
    };
    window.addEventListener(APPS_DOCK_EVENT, onDock);
    return () => window.removeEventListener(APPS_DOCK_EVENT, onDock);
  }, [windowId]);

  const executeCommand = useEffectEvent(async (result: CommandBarResult) => {
    const current = snapshotRef.current;
    const browserWindow = current && windowById(current, windowId);
    const active = current && itemById(current, browserWindow?.activeItemId ?? null);
    const activeSpaceProfileId =
      current?.spaces.find((space) => space.id === browserWindow?.activeSpaceId)?.profileId ?? null;
    switch (result.action) {
      case "activate-item":
        if (result.itemId) await activateItem(result.itemId);
        break;
      case "restore-item":
        if (result.itemId) {
          await bridge.restoreItem({ itemId: result.itemId });
          await activateItem(result.itemId);
        }
        break;
      case "open-history":
        if (result.url) await createTab(result.url, result.title);
        break;
      case "new-tab":
        await createTab();
        break;
      case "new-space": {
        const created = await bridge.createSpace({
          name: "New space",
          icon: "✦",
          color: "#5865d8",
        });
        await activateSpace(created.id);
        break;
      }
      case "copy-url":
        if (active?.url) await navigator.clipboard.writeText(active.url);
        break;
      case "pin-item":
        if (active && browserWindow?.activeSpaceId)
          await bridge.moveItem({
            itemId: active.id,
            kind: "pinned",
            spaceId: browserWindow.activeSpaceId,
            parentId: null,
            index: 0,
          });
        break;
      case "favorite-item":
        if (active)
          await bridge.moveItem({
            itemId: active.id,
            kind: "favorite",
            spaceId: null,
            ...(activeSpaceProfileId === null ? {} : { profileId: activeSpaceProfileId }),
            parentId: null,
            index: 0,
          });
        break;
      case "archive-item":
        if (active) await bridge.archiveItems({ itemIds: [active.id] });
        break;
      case "split-item":
        if (active) await splitWith(active);
        break;
      case "toggle-sidebar":
        toggleSidebar();
        break;
      case "toggle-panel":
        togglePanel();
        break;
      case "separate-profile":
        if (browserWindow?.activeSpaceId)
          await bridge.separateSpaceProfile({ spaceId: browserWindow.activeSpaceId });
        break;
      case "ask-agent": {
        if (!browserWindow?.panelOpen) await bridge.updateWindow({ windowId, panelOpen: true });
        window.dispatchEvent(
          new CustomEvent<AskAgentEventDetail>(SLP_BROWSER_ASK_AGENT_EVENT, {
            detail: {
              windowId,
              sourceItemId: active?.id ?? null,
              text: result.text ?? result.title.replace(/^Ask agent:\s*/, ""),
            },
          }),
        );
        break;
      }
      case "search": {
        if (!result.url || !browserWindow) break;
        if (commandIntent?.mode === "location" && active) {
          const live = current?.live.find((state) => state.itemId === active.id);
          if (live?.tabId) {
            await navigateBrowserTab(live.tabId, result.url);
            break;
          }
        }
        await createTab(result.url, hostForTitle(result.url));
        break;
      }
    }
  });

  if (loadError && !snapshot)
    return <BridgeLoadFailure error={loadError} onRetry={() => void refresh()} />;
  if (!snapshot) return <ShellLoading />;
  const browserWindow = windowById(snapshot, windowId);
  const fallbackSpace = snapshot.spaces[0];
  if (!browserWindow)
    return (
      <BridgeLoadFailure
        error={new Error(`Window ${windowId} is not in the browser snapshot`)}
        onRetry={() => void refresh()}
      />
    );
  if (!fallbackSpace)
    return (
      <BridgeLoadFailure
        error={new Error("No browser spaces exist")}
        onRetry={() => void refresh()}
      />
    );
  const activeSpace = spaceById(snapshot, browserWindow.activeSpaceId) ?? fallbackSpace;
  const baseActiveItemId = peek?.previousItemId ?? browserWindow.activeItemId;
  const activeItem = itemById(snapshot, baseActiveItemId);
  const activeLive = snapshot.live.find((state) => state.itemId === activeItem?.id) ?? null;
  const activeSplit =
    snapshot.splits.find(
      (split) => baseActiveItemId !== null && split.paneItemIds.includes(baseActiveItemId),
    ) ?? null;
  const guests = snapshot.live.flatMap((live): BrowserGuestDescriptor[] => {
    if (!live.tabId || live.windowId !== windowId) return [];
    const item = itemById(snapshot, live.itemId);
    if (!item) return [];
    const itemGhostPartition =
      item.ghostPartition !== undefined && item.ghostPartition !== null
        ? item.ghostPartition
        : undefined;
    const liveGhostPartition =
      live.partition !== undefined && isWheelhouseGhostPartition(live.partition)
        ? live.partition
        : undefined;
    const legacyGhostRow =
      item.kind === "today" &&
      item.pinnedUrl === null &&
      (item.title.trim().toLowerCase() === "ghost tab" ||
        item.id.toLowerCase().startsWith("ghost"));
    const isGhost =
      live.ghost === true ||
      itemGhostPartition !== undefined ||
      liveGhostPartition !== undefined ||
      legacyGhostRow;
    const effectiveGhostPartition = liveGhostPartition ?? itemGhostPartition;
    // Fail closed: Ghost tabs must always mount on a valid ephemeral ghost-* partition and
    // must never fall back to a normal persistent space profile.
    if (
      isGhost &&
      (effectiveGhostPartition === undefined ||
        !isWheelhouseGhostPartition(effectiveGhostPartition))
    ) {
      return [];
    }
    const effectivePartition = isGhost ? effectiveGhostPartition : live.partition;
    const space = spaceById(snapshot, item.spaceId) ?? activeSpace;
    return [
      {
        itemId: item.id,
        tabId: live.tabId,
        initialUrl: item.url,
        profileId: item.profileId ?? space.profileId,
        ...(effectivePartition !== undefined ? { partitionOverride: effectivePartition } : {}),
      },
    ];
  });
  const peekItem = peek ? itemById(snapshot, peek.itemId) : null;
  const style = {
    "--slp-space-color": activeSpace.color ?? "#5865d8",
    "--slp-sidebar-width": browserWindow.sidebarCollapsed
      ? "0px"
      : `${browserWindow.sidebarWidth}px`,
    "--wh-sidebar-width": `${browserWindow.sidebarWidth}px`,
  } as CSSProperties;

  const dockShown = dockOpen && !browserWindow.panelOpen;
  const toolbarWithDock = (
    <>
      {slots?.toolbar}
      <DockToggle open={dockShown} onToggle={toggleDock} />
    </>
  );

  const itemSlots: BrowserShellItemSlots = {
    ...(slots?.tabBadge === undefined ? {} : { tabBadge: slots.tabBadge }),
    ...(slots?.pageOverlay === undefined ? {} : { pageOverlay: slots.pageOverlay }),
    ...(slots?.folderRows === undefined ? {} : { folderRows: slots.folderRows }),
  };

  return (
    <ShellItemSlotsProvider value={itemSlots}>
      <div className="wh" style={{ display: "contents" }}>
        <div
          ref={shellRef}
          className="slp-browser-shell"
          data-window-id={windowId}
          data-sidebar={browserWindow.sidebarCollapsed ? "hidden" : "shown"}
          {...chromeAttributes}
          style={style}
        >
          <TabHost
            windowId={windowId}
            guests={guests}
            {...(guestRenderer ? { renderGuest: guestRenderer } : {})}
          >
            <div className="slp-shell-layout">
              {!browserWindow.sidebarCollapsed || sidebarLeaving ? (
                <Sidebar
                  toolbar={
                    <SidebarToolbar
                      item={activeItem}
                      nav={{
                        live: activeLive,
                        sidebarCollapsed: browserWindow.sidebarCollapsed,
                        onToggleSidebar: toggleSidebar,
                        reportError,
                      }}
                      toolbar={toolbarWithDock}
                      panelOpen={browserWindow.panelOpen}
                      onTogglePanel={togglePanel}
                      onOpenLocation={(origin) =>
                        openCommand("location", activeItem?.url ?? "", origin)
                      }
                    />
                  }
                  leaving={sidebarLeaving && browserWindow.sidebarCollapsed}
                  onSwipeSpace={swipeSpace}
                  bridge={bridge}
                  snapshot={snapshot}
                  activeSpace={activeSpace}
                  activeItemId={baseActiveItemId}
                  hiddenItemId={peek?.itemId ?? null}
                  onActivateItem={(itemId) => void activateItem(itemId)}
                  onActivateSpace={(spaceId) => slideToSpace(spaceId)}
                  onNewTab={() => openCommand("new-tab")}
                  onSplit={(item) => void splitWith(item)}
                  reportError={reportError}
                  appsRail={slots?.appsRail}
                />
              ) : null}
              <main className="slp-browser-main">
                <StatusStripMount>{slots?.statusStrip}</StatusStripMount>
                {browserWindow.sidebarCollapsed ? (
                  <AddressBar
                    item={activeItem}
                    nav={{
                      live: activeLive,
                      sidebarCollapsed: browserWindow.sidebarCollapsed,
                      onToggleSidebar: toggleSidebar,
                      reportError,
                    }}
                    toolbar={toolbarWithDock}
                    panelOpen={browserWindow.panelOpen}
                    onTogglePanel={togglePanel}
                    onOpenLocation={(origin) =>
                      openCommand("location", activeItem?.url ?? "", origin)
                    }
                  />
                ) : null}
                <div className="slp-content-area">
                  <AgentIndicatorsMount>
                    {slots?.agentIndicators?.({
                      windowId,
                      reportError,
                      activeItemId: baseActiveItemId,
                      titleFor: (itemId) => {
                        const item = itemById(snapshot, itemId);
                        return item === null ? "a tab" : itemDisplayTitle(item);
                      },
                    })}
                  </AgentIndicatorsMount>
                  {baseActiveItemId ? (
                    activeSplit ? (
                      <SplitView
                        bridge={bridge}
                        split={activeSplit}
                        snapshot={snapshot}
                        activeItemId={baseActiveItemId}
                        onActivateItem={(itemId) => void activateItem(itemId)}
                        reportError={reportError}
                        obscured={peek !== null}
                        motion={mainMotion.motion}
                        revealItemId={splitReveal?.itemId ?? null}
                      />
                    ) : (
                      <>
                        <TabSurface
                          itemId={baseActiveItemId}
                          visible={peek === null}
                          className="slp-main-surface"
                          cornerRadius={10}
                          {...(mainMotion.motion === undefined
                            ? {}
                            : { motion: mainMotion.motion })}
                        />
                        {slots?.pageOverlay === undefined ? null : (
                          <div className="slp-page-overlay">
                            {slots.pageOverlay(baseActiveItemId)}
                          </div>
                        )}
                      </>
                    )
                  ) : (
                    <div className="slp-empty-content">
                      <SpaceGlyphPlaceholder space={activeSpace.name} />
                      <h1>{activeSpace.name}</h1>
                      <p>No tab is open in this space.</p>
                      <Button onClick={() => openCommand("new-tab")}>New tab</Button>
                    </div>
                  )}
                </div>
              </main>
              {browserWindow.panelOpen ? (
                <AgentPanelMount>{slots?.agentPanel}</AgentPanelMount>
              ) : null}
              {dockShown ? (
                <RightDockMount onClose={() => setDockOpen(false)}>
                  {slots?.rightDock}
                </RightDockMount>
              ) : null}
            </div>
            {commandIntent ? (
              <BrowserCommandBar
                key={commandIntent.key}
                bridge={bridge}
                snapshot={snapshot}
                windowId={windowId}
                mode={commandIntent.mode}
                initialQuery={commandIntent.query}
                searchEngine={searchEngine}
                onClose={() => setCommandIntent(null)}
                onExecute={executeCommand}
                origin={commandOrigin}
                {...(slots?.commandProviders ? { providers: slots.commandProviders } : {})}
              />
            ) : null}
            {peek && peekItem ? (
              <PeekOverlay
                itemId={peek.itemId}
                title={itemDisplayTitle(peekItem)}
                closing={peek.closing === true}
                onExpand={expandPeek}
                onClose={closePeek}
                onClosed={finishPeekClose}
              />
            ) : null}
          </TabHost>
          {actionError ? (
            <div className="slp-error-toast" role="alert">
              <span>{actionError}</span>
              <button type="button" onClick={() => setActionError(null)}>
                Dismiss
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </ShellItemSlotsProvider>
  );
}

function cycleTab(
  snapshot: BrowserStoreSnapshot | null,
  windowId: BrowserWindowId,
  direction: number,
  activate: (id: BrowserItemId) => Promise<void>,
) {
  const browserWindow = snapshot && windowById(snapshot, windowId);
  if (!snapshot || !browserWindow) return;
  const items = snapshot.items
    .filter((item) => item.kind === "today" && item.spaceId === browserWindow.activeSpaceId)
    .toSorted((a, b) => a.position - b.position);
  if (!items.length) return;
  const current = items.findIndex((item) => item.id === browserWindow.activeItemId);
  const next = items[(current + direction + items.length) % items.length];
  if (next) void activate(next.id);
}

function cycleSpace(
  snapshot: BrowserStoreSnapshot | null,
  windowId: BrowserWindowId,
  direction: number,
  activate: (id: SpaceId) => Promise<void>,
) {
  const browserWindow = snapshot && windowById(snapshot, windowId);
  if (!snapshot || !browserWindow) return;
  const spaces = snapshot.spaces.toSorted((a, b) => a.position - b.position);
  const current = spaces.findIndex((space) => space.id === browserWindow.activeSpaceId);
  const next = spaces[(current + direction + spaces.length) % spaces.length];
  if (next) void activate(next.id);
}

function hostForTitle(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}

function ShellLoading() {
  return (
    <div className="slp-shell-loading" aria-label="Loading browser">
      <div />
      <main>
        <div />
        <div />
      </main>
    </div>
  );
}

function BridgeLoadFailure({
  error,
  onRetry,
}: {
  readonly error: Error;
  readonly onRetry: () => void;
}) {
  return (
    <div className="slp-bridge-message" role="alert">
      <strong>Browser data did not load</strong>
      <p>{error.message}</p>
      <Button onClick={onRetry}>Retry</Button>
    </div>
  );
}

function DesktopBridgeRequired() {
  return (
    <div className="slp-bridge-message">
      <strong>Wheelhouse</strong>
      <p>Open this window in the desktop app.</p>
    </div>
  );
}

function SpaceGlyphPlaceholder({ space }: { readonly space: string }) {
  return (
    <div className="slp-empty-space-glyph" aria-hidden="true">
      {space.slice(0, 1)}
    </div>
  );
}

const APPS_DOCK_EVENT = "slp-apps:dock";
const dockOpenKey = (windowId: BrowserWindowId) => `wheelhouse.dockOpen.${windowId}`;

function readDockOpen(windowId: BrowserWindowId): boolean {
  try {
    return window.localStorage.getItem(dockOpenKey(windowId)) === "1";
  } catch {
    return false;
  }
}

function writeDockOpen(windowId: BrowserWindowId, open: boolean): void {
  try {
    if (open) window.localStorage.setItem(dockOpenKey(windowId), "1");
    else window.localStorage.removeItem(dockOpenKey(windowId));
  } catch {
    return;
  }
}

function escapeClosesSide(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest('[role="menu"], [role="dialog"], [role="listbox"], [role="combobox"]'))
    return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
    return target.value === "";
  if (target instanceof HTMLElement && target.isContentEditable)
    return (target.textContent ?? "").trim() === "";
  return true;
}
