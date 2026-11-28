/* oxlint-disable shadcn/no-unknown-classes -- Split view geometry is defined in browserShell.css. */
import type {
  BrowserItemId,
  BrowserStoreSnapshot,
  Split,
  SplitLayout,
  SlpBrowserBridge,
} from "@t3tools/contracts";
import { Columns2, Grid2X2, Rows2, X } from "lucide-react";
import { useEffectEvent, useLayoutEffect, type CSSProperties, type ReactNode } from "react";

import type { BrowserSurfaceMotion } from "~/browser/browserSurfaceStore";
import { SPLIT_REVEAL, useSurfaceMotion } from "../../design/surfaceMotion";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { TabSurface } from "../tabHost";
import { useShellItemSlots } from "./slotsContext";
import { ItemFavicon } from "./Sidebar";
import { itemDisplayTitle } from "./types";

export function SplitView(props: {
  readonly bridge: SlpBrowserBridge;
  readonly split: Split;
  readonly snapshot: BrowserStoreSnapshot;
  readonly activeItemId: BrowserItemId | null;
  readonly onActivateItem: (itemId: BrowserItemId) => void;
  readonly reportError: (error: unknown) => void;
  readonly obscured?: boolean;
  readonly motion?: BrowserSurfaceMotion | undefined;
  readonly revealItemId?: BrowserItemId | null;
}) {
  const {
    bridge,
    split,
    snapshot,
    activeItemId,
    onActivateItem,
    reportError,
    obscured = false,
    motion,
    revealItemId = null,
  } = props;
  const { pageOverlay } = useShellItemSlots();
  const items = split.paneItemIds
    .map((id) => snapshot.items.find((item) => item.id === id))
    .filter((item) => item !== undefined);
  const updateLayout = (layout: SplitLayout) => {
    const ratios = layout === "grid" ? [0.5, 0.5] : items.map(() => 1 / items.length);
    void bridge.updateSplit({ splitId: split.id, layout, ratios }).catch(reportError);
  };
  return (
    <section className="slp-split-view" aria-label={`${items.length}-tab split view`}>
      <div className="slp-split-toolbar" role="toolbar" aria-label="Split view controls">
        <Columns2 aria-hidden="true" />
        <strong>Split view</strong>
        <div className="slp-layout-options" role="group" aria-label="Split layout">
          <LayoutButton layout="row" current={split.layout} label="Row" onClick={updateLayout}>
            <Columns2 />
          </LayoutButton>
          <LayoutButton
            layout="column"
            current={split.layout}
            label="Column"
            onClick={updateLayout}
          >
            <Rows2 />
          </LayoutButton>
          <LayoutButton layout="grid" current={split.layout} label="Grid" onClick={updateLayout}>
            <Grid2X2 />
          </LayoutButton>
        </div>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => void bridge.dissolveSplit({ splitId: split.id }).catch(reportError)}
        >
          <X /> Dissolve
        </Button>
      </div>
      <RatioControls split={split} bridge={bridge} reportError={reportError} />
      <div
        className={cn("slp-split-panes", `is-${split.layout}`, `has-${items.length}`)}
        style={splitGridStyle(split)}
      >
        {items.map((item) => (
          <SplitPane
            key={item.id}
            itemId={item.id}
            active={activeItemId === item.id}
            revealing={revealItemId === item.id}
            visible={!obscured}
            motion={motion}
            onActivate={() => {
              if (activeItemId !== item.id) onActivateItem(item.id);
            }}
            title={
              <>
                <ItemFavicon item={item} />
                <span>{itemDisplayTitle(item)}</span>
              </>
            }
            overlay={pageOverlay?.(item.id)}
          />
        ))}
      </div>
    </section>
  );
}

function SplitPane(props: {
  readonly itemId: BrowserItemId;
  readonly active: boolean;
  readonly revealing: boolean;
  readonly visible: boolean;
  readonly motion: BrowserSurfaceMotion | undefined;
  readonly onActivate: () => void;
  readonly title: ReactNode;
  readonly overlay: ReactNode;
}) {
  const reveal = useSurfaceMotion();
  const revealOnJoin = useEffectEvent(() => reveal.play(SPLIT_REVEAL));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals a pane's leased page when the shell marks it as the pane that just joined
  useLayoutEffect(() => {
    if (props.revealing) revealOnJoin();
  }, [props.revealing]);
  const motion = reveal.motion ?? props.motion;
  return (
    <div
      className={cn(
        "slp-split-pane",
        props.active && "is-active",
        props.revealing && "is-revealing",
      )}
      onPointerDown={props.onActivate}
    >
      <div className="slp-split-pane-title">{props.title}</div>
      <TabSurface
        itemId={props.itemId}
        visible={props.visible}
        className="slp-split-pane-surface"
        cornerRadius={8}
        zIndex={31}
        {...(motion === undefined ? {} : { motion })}
      />
      {props.overlay === undefined ? null : (
        <div className="slp-page-overlay slp-split-pane-overlay">{props.overlay}</div>
      )}
    </div>
  );
}

function LayoutButton(props: {
  readonly layout: SplitLayout;
  readonly current: SplitLayout;
  readonly label: string;
  readonly onClick: (layout: SplitLayout) => void;
  readonly children: React.ReactNode;
}) {
  const { layout, current, label, onClick, children } = props;
  return (
    <Button
      variant={current === layout ? "secondary" : "ghost"}
      size="xs"
      aria-pressed={current === layout}
      onClick={() => onClick(layout)}
    >
      {children}
      {label}
    </Button>
  );
}

function RatioControls(props: {
  readonly split: Split;
  readonly bridge: SlpBrowserBridge;
  readonly reportError: (error: unknown) => void;
}) {
  const { split, bridge, reportError } = props;
  const setRatio = (index: number, value: number) => {
    if (split.layout === "grid") {
      const ratios = [...split.ratios];
      ratios[index] = value;
      void bridge.updateSplit({ splitId: split.id, ratios }).catch(reportError);
      return;
    }
    const remaining = 1 - value;
    const otherTotal = split.ratios.reduce(
      (sum, ratio, ratioIndex) => (ratioIndex === index ? sum : sum + ratio),
      0,
    );
    const ratios = split.ratios.map((ratio, ratioIndex) =>
      ratioIndex === index ? value : (ratio / otherTotal) * remaining,
    );
    void bridge.updateSplit({ splitId: split.id, ratios }).catch(reportError);
  };
  if (split.layout === "row" && split.paneItemIds.length > 2) return null;
  return (
    <div className="slp-ratio-controls">
      {split.layout === "grid" ? (
        <>
          <label>
            Left column{" "}
            <input
              aria-label="Left column width"
              type="range"
              min={20}
              max={80}
              value={Math.round((split.ratios[0] ?? 0.5) * 100)}
              onChange={(event) => setRatio(0, Number(event.target.value) / 100)}
            />
          </label>
          <label>
            Top row{" "}
            <input
              aria-label="Top row height"
              type="range"
              min={20}
              max={80}
              value={Math.round((split.ratios[1] ?? 0.5) * 100)}
              onChange={(event) => setRatio(1, Number(event.target.value) / 100)}
            />
          </label>
        </>
      ) : (
        <label>
          Balance{" "}
          <input
            aria-label="Split balance"
            type="range"
            min={20}
            max={80}
            value={Math.round((split.ratios[0] ?? 0.5) * 100)}
            onChange={(event) => setRatio(0, Number(event.target.value) / 100)}
          />
        </label>
      )}
    </div>
  );
}

function splitGridStyle(split: Split): CSSProperties {
  if (split.layout === "row")
    return { gridTemplateColumns: split.ratios.map((ratio) => `${ratio}fr`).join(" ") };
  if (split.layout === "column")
    return { gridTemplateRows: split.ratios.map((ratio) => `${ratio}fr`).join(" ") };
  const column = split.ratios[0] ?? 0.5;
  const row = split.ratios[1] ?? 0.5;
  return {
    gridTemplateColumns: `${column}fr ${1 - column}fr`,
    gridTemplateRows: split.paneItemIds.length === 2 ? "1fr" : `${row}fr ${1 - row}fr`,
  };
}
