/* oxlint-disable shadcn/no-unknown-classes -- Browser toolbar layout is defined in browserShell.css and the Carbon Copy skin. */
import type { BrowserItem, BrowserItemLiveState } from "@t3tools/contracts";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Globe,
  Lock,
  PanelLeft,
  PanelRight,
  RefreshCw,
  RotateCw,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { goBackBrowserTab, goForwardBrowserTab, refreshBrowserTab } from "../tabHost";
import { Button } from "~/components/ui/button";

export interface BrowserNavProps {
  readonly live: BrowserItemLiveState | null;
  readonly sidebarCollapsed: boolean;
  readonly onToggleSidebar: () => void;
  readonly reportError: (error: unknown) => void;
}

function BrowserNav({ live, sidebarCollapsed, onToggleSidebar, reportError }: BrowserNavProps) {
  return (
    <div className="slp-history-controls">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
        onClick={onToggleSidebar}
      >
        <PanelLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Back"
        disabled={!live?.canGoBack}
        onClick={() => live?.tabId && void goBackBrowserTab(live.tabId).catch(reportError)}
      >
        <ArrowLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Forward"
        disabled={!live?.canGoForward}
        onClick={() => live?.tabId && void goForwardBrowserTab(live.tabId).catch(reportError)}
      >
        <ArrowRight />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={live?.loading ? "Reloading" : "Reload"}
        disabled={!live?.tabId || live.loading}
        onClick={() => live?.tabId && void refreshBrowserTab(live.tabId).catch(reportError)}
      >
        {live?.loading ? <RotateCw className="slp-loading-icon" /> : <RefreshCw />}
      </Button>
    </div>
  );
}

const SECOND_LEVEL_LABELS = new Set(["ac", "co", "com", "edu", "gov", "net", "org"]);

function splitHost(host: string): { readonly sub: string; readonly domain: string } {
  const labels = host.split(".");
  if (labels.length <= 2 || /^[\d.]+$/.test(host)) return { sub: "", domain: host };
  const tld = labels.at(-1) ?? "";
  const second = labels.at(-2) ?? "";
  const keep = tld.length === 2 && SECOND_LEVEL_LABELS.has(second) ? 3 : 2;
  if (labels.length <= keep) return { sub: "", domain: host };
  return {
    sub: labels.slice(0, -keep).join("."),
    domain: labels.slice(-keep).join("."),
  };
}

function splitDisplayUrl(url: string | null): {
  readonly sub: string;
  readonly host: string;
  readonly rest: string;
  readonly secure: boolean;
} {
  if (!url || url === "about:blank") return { sub: "", host: "", rest: "", secure: false };
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.replace(/^www\./, "");
    const { sub, domain } = splitHost(hostname);
    const rest = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
    return { sub, host: domain || url, rest, secure: parsed.protocol === "https:" };
  } catch {
    return { sub: "", host: url, rest: "", secure: false };
  }
}

function AddressPill(props: {
  readonly item: BrowserItem | null;
  readonly onOpenLocation: (origin: DOMRect) => void;
  readonly reportError: (error: unknown) => void;
}) {
  const { item, onOpenLocation, reportError } = props;
  const [copied, setCopied] = useState(false);
  const { sub, host, rest, secure } = splitDisplayUrl(item?.url ?? null);
  return (
    <div className="slp-address-pill">
      <button
        type="button"
        className="slp-address-display"
        aria-label={item?.url ? `Address: ${item.url}` : "Search or enter address"}
        onClick={(event) => onOpenLocation(event.currentTarget.getBoundingClientRect())}
      >
        {secure ? <Lock aria-hidden="true" /> : <Globe aria-hidden="true" />}
        {host ? (
          <span className="slp-address-text">
            {sub ? <span className="slp-address-sub">{sub}</span> : null}
            <span className="slp-address-host">{sub ? `.${host}` : host}</span>
            {rest ? <span className="slp-address-rest">{rest}</span> : null}
          </span>
        ) : (
          <span className="slp-address-placeholder">Search or enter address</span>
        )}
      </button>
      <button
        type="button"
        className="slp-address-copy"
        aria-label={copied ? "Copied" : "Copy URL"}
        disabled={!item?.url}
        onClick={() => {
          if (!item?.url) return;
          void navigator.clipboard
            .writeText(item.url)
            .then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            })
            .catch(reportError);
        }}
      >
        {copied ? <Check /> : <Copy />}
      </button>
    </div>
  );
}

function PanelToggle(props: { readonly open: boolean; readonly onToggle: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Toggle agent panel"
      aria-pressed={props.open}
      onClick={props.onToggle}
    >
      <PanelRight />
    </Button>
  );
}

export function SidebarToolbar(props: {
  readonly item: BrowserItem | null;
  readonly nav: BrowserNavProps;
  readonly toolbar?: ReactNode;
  readonly panelOpen: boolean;
  readonly onTogglePanel: () => void;
  readonly onOpenLocation: (origin: DOMRect) => void;
}) {
  return (
    <header className="slp-sidebar-toolbar">
      <div className="slp-sidebar-toolbar-row">
        <BrowserNav {...props.nav} />
        <div className="slp-sidebar-toolbar-end">
          {props.toolbar === undefined ? null : (
            <div className="slp-toolbar-slot">{props.toolbar}</div>
          )}
          <PanelToggle open={props.panelOpen} onToggle={props.onTogglePanel} />
        </div>
      </div>
      <AddressPill
        item={props.item}
        onOpenLocation={props.onOpenLocation}
        reportError={props.nav.reportError}
      />
    </header>
  );
}

export function AddressBar(props: {
  readonly item: BrowserItem | null;
  readonly nav: BrowserNavProps;
  readonly toolbar?: ReactNode;
  readonly panelOpen: boolean;
  readonly onTogglePanel: () => void;
  readonly onOpenLocation: (origin: DOMRect) => void;
}) {
  return (
    <header className="slp-address-bar">
      <BrowserNav {...props.nav} />
      <AddressPill
        item={props.item}
        onOpenLocation={props.onOpenLocation}
        reportError={props.nav.reportError}
      />
      {props.toolbar === undefined ? null : <div className="slp-toolbar-slot">{props.toolbar}</div>}
      <PanelToggle open={props.panelOpen} onToggle={props.onTogglePanel} />
    </header>
  );
}
